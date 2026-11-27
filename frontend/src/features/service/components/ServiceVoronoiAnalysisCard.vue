<script setup>
import { computed, ref } from 'vue'
import { useResizableCard } from '../composables/useResizableCard.js'
import { formatStationShortTitle } from '../models/serviceLiveStatus.js'

// 左侧栏独立卡片「泰森服务区」：
// 1. 以色彩分层的三列指标卡 + 微进度条展示当前站点泰森面积、10 分钟覆盖面积与平均到站车程；
// 2. 以带符号徽标的 2×2 地标芯片展示真实涵盖主要区域（不显示无关的功能构成）；
// 3. 支持右下角手柄自由拖拽调节宽高与内容等比缩放（双击恢复默认）。

const props = defineProps({
  analysis: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits(['resize-width'])

const cardRef = ref(null)
const {
  isResizing,
  resizableStyle,
  startResize,
  resetSize,
} = useResizableCard({
  cardRef,
  baseWidth: 388,
  baseHeight: 194,
  minWidth: 300,
  maxWidth: 560,
  minHeight: 152,
  maxHeight: 380,
  onResizeWidth: width => emit('resize-width', width),
})

const shortStationName = computed(() => (
  props.analysis?.stationName ? formatStationShortTitle(props.analysis.stationName) : ''
))

const displayedPlaces = computed(() => (
  Array.isArray(props.analysis?.samplePlaces) ? props.analysis.samplePlaces.slice(0, 4) : []
))

// 泰森面积占比进度条宽度（单站占比通常 0.5%~12%，适度放大可视化比例以便区分大小）
const voronoiBarWidth = computed(() => {
  const pct = props.analysis?.voronoiSharePct
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0) return '0%'
  return `${Math.min(100, Math.max(8, pct * 8)).toFixed(1)}%`
})

const coverageBarWidth = computed(() => {
  const pct = props.analysis?.serviceCoveragePct
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0) return '0%'
  return `${Math.min(100, Math.max(8, pct)).toFixed(1)}%`
})

const travelBarWidth = computed(() => {
  const mins = props.analysis?.avgTravelMin
  if (typeof mins !== 'number' || !Number.isFinite(mins) || mins <= 0) return '0%'
  return `${Math.min(100, Math.max(10, (mins / 10) * 100)).toFixed(1)}%`
})
</script>

<template>
  <section
    ref="cardRef"
    class="voronoi-card"
    :class="{ 'is-resizing': isResizing }"
    :style="resizableStyle"
    aria-label="泰森服务区分析"
  >
    <header class="card-head">
      <h2 class="card-title">泰森服务区</h2>

      <span
        v-if="shortStationName"
        class="station-pill"
        :title="props.analysis?.stationName"
      >
        <span class="station-pill-dot" aria-hidden="true"></span>
        <span class="station-pill-text">{{ shortStationName }}</span>
      </span>
    </header>

    <div v-if="!props.analysis" class="empty-note">
      正在加载单站泰森服务区数据…
    </div>

    <div v-else-if="props.analysis.scope === 'none'" class="empty-note">
      当前站点为「{{ props.analysis.statusReason || props.analysis.statusLabel }}」，暂未划定 10 分钟泰森服务区。
    </div>

    <div v-else class="card-body">
      <!-- 核心覆盖指标：三枚带色彩分层与微进度条的数据卡 -->
      <div class="metrics-grid">
        <div class="metric-tile is-teal">
          <div class="metric-top">
            <svg class="tile-icon" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 1.8 12 4.6v4.8L7 12.2 2 9.4V4.6L7 1.8Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
            </svg>
            <span class="metric-kicker">泰森面积</span>
          </div>
          <div class="metric-num-line">
            <strong class="metric-num">
              {{ props.analysis.voronoiAreaKm2 != null ? props.analysis.voronoiAreaKm2 : '—' }}
            </strong>
            <span v-if="props.analysis.voronoiAreaKm2 != null" class="metric-unit">km²</span>
          </div>
          <div class="metric-bar" aria-hidden="true">
            <span class="metric-bar-fill" :style="{ width: voronoiBarWidth }"></span>
          </div>
          <span class="metric-sub">
            {{ props.analysis.voronoiSharePct != null ? `占全区 ${props.analysis.voronoiSharePct}%` : '紧邻更近站' }}
          </span>
        </div>

        <div class="metric-tile is-sky">
          <div class="metric-top">
            <svg class="tile-icon" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="5" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2.4 1.6" />
              <circle cx="7" cy="7" r="2.2" stroke="currentColor" stroke-width="1.2" />
            </svg>
            <span class="metric-kicker">10分覆盖</span>
          </div>
          <div class="metric-num-line">
            <strong class="metric-num">
              {{ props.analysis.serviceAreaKm2 != null ? props.analysis.serviceAreaKm2 : '—' }}
            </strong>
            <span v-if="props.analysis.serviceAreaKm2 != null" class="metric-unit">km²</span>
          </div>
          <div class="metric-bar" aria-hidden="true">
            <span class="metric-bar-fill" :style="{ width: coverageBarWidth }"></span>
          </div>
          <span class="metric-sub">
            {{ props.analysis.serviceCoveragePct != null ? `覆盖全区 ${props.analysis.serviceCoveragePct}%` : '10分可达范围' }}
          </span>
        </div>

        <div class="metric-tile is-amber">
          <div class="metric-top">
            <svg class="tile-icon" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="5" stroke="currentColor" stroke-width="1.2" />
              <path d="M7 4.2V7l2 1.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span class="metric-kicker">平均车程</span>
          </div>
          <div class="metric-num-line">
            <strong class="metric-num">
              {{ props.analysis.avgTravelMin != null ? props.analysis.avgTravelMin : '—' }}
            </strong>
            <span v-if="props.analysis.avgTravelMin != null" class="metric-unit">分</span>
          </div>
          <div class="metric-bar" aria-hidden="true">
            <span class="metric-bar-fill" :style="{ width: travelBarWidth }"></span>
          </div>
          <span class="metric-sub">区内 {{ props.analysis.poiTotalCount }} 处地标</span>
        </div>
      </div>

      <!-- 涵盖主要区域：2×2 柔光地标芯片网格 -->
      <div v-if="displayedPlaces.length > 0" class="places-block">
        <div class="places-head">
          <span class="places-caption">涵盖主要区域</span>
          <span class="places-count">共 {{ props.analysis.poiTotalCount }} 处</span>
        </div>
        <ul class="place-grid" role="list">
          <li
            v-for="place in displayedPlaces"
            :key="place.name"
            class="place-chip"
            :title="`${place.fullName}（${place.categoryLabel}）`"
          >
            <span class="place-pin-badge" aria-hidden="true">
              <svg viewBox="0 0 14 14" fill="none">
                <path
                  d="M7 1.7a3.6 3.6 0 0 0-3.6 3.6c0 2.5 3.6 6.4 3.6 6.4s3.6-3.9 3.6-6.4A3.6 3.6 0 0 0 7 1.7Z"
                  stroke="currentColor"
                  stroke-width="1.3"
                />
                <circle cx="7" cy="5.3" r="1.15" fill="currentColor" />
              </svg>
            </span>
            <span class="place-name">{{ place.name }}</span>
          </li>
        </ul>
      </div>
    </div>

    <div
      class="card-resize-handle"
      role="separator"
      aria-label="拖拉调整泰森服务区卡片大小，双击恢复默认"
      title="拖拉调整卡片大小（双击恢复默认）"
      @pointerdown="startResize"
      @dblclick="resetSize"
    >
      <svg class="resize-icon" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M4.5 10.5 10.5 4.5M8 10.5 10.5 8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
      </svg>
    </div>
  </section>
</template>

<style scoped>
.voronoi-card {
  --card-scale: 1;
  position: relative;
  flex: 0 0 auto;
  padding: calc(10px * var(--card-scale)) calc(12px * var(--card-scale)) calc(10px * var(--card-scale));
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-card, 12px);
  background: linear-gradient(180deg, #ffffff 0%, #fcfefe 100%);
  box-shadow: var(--shadow-card, 0 1px 2px rgba(15, 23, 42, 0.04));
  display: flex;
  flex-direction: column;
  gap: calc(8px * var(--card-scale));
  overflow: hidden;
  transition: border-color 0.16s var(--ease-out, ease), box-shadow 0.16s var(--ease-out, ease);
}

.voronoi-card.is-resizing {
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
  font-size: calc(12.5px * var(--card-scale));
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary, #111827);
  line-height: 1.25;
  flex-shrink: 0;
}

.station-pill {
  min-width: 0;
  max-width: 62%;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(15, 118, 110, 0.18);
  background: rgba(240, 253, 250, 0.9);
  color: #0f766e;
  font-size: calc(10px * var(--card-scale));
  font-weight: 500;
}

.station-pill-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #0f766e;
  flex-shrink: 0;
}

.station-pill-text {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.empty-note {
  padding: 10px 4px;
  font-size: calc(11.5px * var(--card-scale));
  color: #64748b;
  line-height: 1.5;
}

.card-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: calc(8px * var(--card-scale));
}

/* 三枚色彩分层指标卡 */
.metrics-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: calc(7px * var(--card-scale));
}

.metric-tile {
  padding: calc(7px * var(--card-scale)) calc(8px * var(--card-scale));
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: calc(3px * var(--card-scale));
  min-width: 0;
}

.metric-tile.is-teal {
  background: linear-gradient(150deg, #f0fdfa 0%, #e6faf5 100%);
  border-color: rgba(15, 118, 110, 0.2);
  --tile-accent: #0f766e;
  --tile-track: rgba(15, 118, 110, 0.14);
}

.metric-tile.is-sky {
  background: linear-gradient(150deg, #f0f9ff 0%, #e6f4fe 100%);
  border-color: rgba(3, 105, 161, 0.18);
  --tile-accent: #0369a1;
  --tile-track: rgba(3, 105, 161, 0.14);
}

.metric-tile.is-amber {
  background: linear-gradient(150deg, #fffbeb 0%, #fef5d4 100%);
  border-color: rgba(180, 83, 9, 0.18);
  --tile-accent: #b45309;
  --tile-track: rgba(180, 83, 9, 0.14);
}

.metric-top {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--tile-accent, #475569);
}

.tile-icon {
  width: calc(12px * var(--card-scale));
  height: calc(12px * var(--card-scale));
  flex-shrink: 0;
}

.metric-kicker {
  font-size: calc(9.8px * var(--card-scale));
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.metric-num-line {
  display: flex;
  align-items: baseline;
  gap: 2px;
}

.metric-num {
  font-size: calc(14px * var(--card-scale));
  font-weight: 600;
  color: #0f172a;
  line-height: 1.15;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}

.metric-unit {
  font-size: calc(9.5px * var(--card-scale));
  font-weight: 500;
  color: #64748b;
}

.metric-bar {
  height: 3px;
  border-radius: 999px;
  background: var(--tile-track, rgba(15, 23, 42, 0.1));
  overflow: hidden;
}

.metric-bar-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--tile-accent, #0f766e);
  transition: width 0.25s ease;
}

.metric-sub {
  font-size: calc(9.5px * var(--card-scale));
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 2×2 涵盖主要区域芯片网格 */
.places-block {
  display: flex;
  flex-direction: column;
  gap: calc(5px * var(--card-scale));
}

.places-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.places-caption {
  font-size: calc(10px * var(--card-scale));
  font-weight: 600;
  color: #475569;
}

.places-count {
  font-size: calc(9.5px * var(--card-scale));
  font-variant-numeric: tabular-nums;
  color: #0f766e;
  background: rgba(15, 118, 110, 0.08);
  padding: 1px 6px;
  border-radius: 999px;
}

.place-grid {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: calc(5px * var(--card-scale)) calc(7px * var(--card-scale));
}

.place-chip {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: calc(4px * var(--card-scale)) calc(7px * var(--card-scale));
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: #f8fafc;
  font-size: calc(10.5px * var(--card-scale));
  font-weight: 500;
  color: #1e293b;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.place-chip:hover {
  background: #f0fdfa;
  border-color: rgba(15, 118, 110, 0.24);
}

.place-pin-badge {
  width: calc(16px * var(--card-scale));
  height: calc(16px * var(--card-scale));
  border-radius: 50%;
  background: rgba(15, 118, 110, 0.11);
  color: #0f766e;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.place-pin-badge svg {
  width: calc(10.5px * var(--card-scale));
  height: calc(10.5px * var(--card-scale));
}

.place-name {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.card-resize-handle {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #94a3b8;
  cursor: nwse-resize;
  border-radius: 4px;
  opacity: 0.72;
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
  .voronoi-card {
    padding: calc(8px * var(--card-scale)) calc(11px * var(--card-scale)) calc(8px * var(--card-scale));
    gap: calc(6px * var(--card-scale));
  }

  .card-body {
    gap: calc(6px * var(--card-scale));
  }

  .metric-tile {
    padding: calc(5.5px * var(--card-scale)) calc(7px * var(--card-scale));
  }

  .metric-num {
    font-size: calc(13.5px * var(--card-scale));
  }
}

@media (max-height: 830px) {
  .voronoi-card {
    padding: calc(7px * var(--card-scale)) calc(10px * var(--card-scale)) calc(7px * var(--card-scale));
    gap: calc(5px * var(--card-scale));
  }

  .metric-num {
    font-size: calc(12.5px * var(--card-scale));
  }
}
</style>
