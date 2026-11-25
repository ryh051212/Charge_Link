<script setup>
import { computed, ref } from 'vue'
import { useResizableCard } from '../composables/useResizableCard.js'
import { buildStationOverviewSummary } from '../models/serviceMonitoringSummary.js'

// 左侧栏卡片 2「站点监控总览」（参照监控设计图，支持拖拉大小与内容等比缩放）：
// 1. 基于真实 S04 247 座站点结构化数据与当前聚焦时刻，渲染「在服 / 闭站 / 非公开 / 待核」四分类环形图；
// 2. 不伪造 S04 缺失的实时设备「维护」遥测，改以真实「非公开（内部/不对外）」呈现并附悬停口径说明；
// 3. 支持悬停圆弧或图例行即时查看单类数量与占比，并支持拖拽右下角手柄调节卡片宽高、驱动圆环与文字自适应缩放。

const props = defineProps({
  stations: {
    type: Array,
    default: () => [],
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  loading: {
    type: Boolean,
    default: false,
  },
  error: {
    type: String,
    default: '',
  },
})

const emit = defineEmits(['retry', 'resize-width'])

const cardRef = ref(null)
const {
  isResizing,
  resizableStyle,
  startResize,
  resetSize,
} = useResizableCard({
  cardRef,
  baseWidth: 348,
  baseHeight: 205,
  minHeight: 148,
  maxHeight: 380,
  onResizeWidth: width => emit('resize-width', width),
})

const hoveredKey = ref(null)

const overview = computed(() => buildStationOverviewSummary(props.stations, props.activeHour))

// 圆环几何常量（112×112 viewBox，半径 40，线宽 13）
const RADIUS = 40
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

// 计算各非零状态分段的 SVG stroke-dasharray / stroke-dashoffset，相邻分段间留出清晰白缝
const donutArcs = computed(() => {
  const total = overview.value.total
  if (!total) return []

  const activeSegments = overview.value.segments.filter(seg => seg.count > 0)
  const gapPx = activeSegments.length > 1 ? 2.2 : 0
  let offset = 0

  return activeSegments.map(seg => {
    const rawLen = (seg.count / total) * CIRCUMFERENCE
    const visibleLen = Math.max(2, rawLen - gapPx)
    const arc = {
      ...seg,
      dashArray: `${visibleLen.toFixed(2)} ${(CIRCUMFERENCE - visibleLen).toFixed(2)}`,
      dashOffset: `${(-offset).toFixed(2)}`,
    }
    offset += rawLen
    return arc
  })
})

const hoveredSegment = computed(() => (
  hoveredKey.value
    ? overview.value.segments.find(seg => seg.key === hoveredKey.value) || null
    : null
))

const shareText = computed(() => {
  if (overview.value.inServiceSharePct == null) return '—'
  return `${overview.value.inServiceSharePct.toFixed(1)}%`
})
</script>

<template>
  <section
    ref="cardRef"
    class="overview-card"
    :class="{ 'is-resizing': isResizing }"
    :style="resizableStyle"
    aria-label="站点监控总览"
  >
    <header class="card-head">
      <h2 class="card-title">站点监控总览</h2>
      <span class="scope-pill" :title="`当前汇总时刻：${overview.clockLabel}`">
        全区 · {{ overview.clockLabel }}
      </span>
    </header>

    <div v-if="props.error && overview.total === 0" class="state-box is-error">
      <p class="state-msg">{{ props.error }}</p>
      <button type="button" class="retry-btn" @click="emit('retry')">重试</button>
    </div>

    <div v-else-if="props.loading && overview.total === 0" class="state-box">
      <p class="state-msg">正在加载 S04 站点供给数据…</p>
    </div>

    <template v-else>
      <div class="overview-body">
        <div class="donut-wrap" @mouseleave="hoveredKey = null">
          <svg
            class="donut-svg"
            viewBox="0 0 112 112"
            role="img"
            :aria-label="`全区 ${overview.total} 座站点，当前在服 ${overview.inServiceCount} 座`"
          >
            <circle
              cx="56"
              cy="56"
              :r="RADIUS"
              fill="none"
              stroke="#edf2f7"
              stroke-width="13"
            />
            <g transform="rotate(-90 56 56)">
              <circle
                v-for="arc in donutArcs"
                :key="arc.key"
                cx="56"
                cy="56"
                :r="RADIUS"
                fill="none"
                :stroke="arc.color"
                stroke-width="13"
                stroke-linecap="butt"
                :stroke-dasharray="arc.dashArray"
                :stroke-dashoffset="arc.dashOffset"
                class="donut-arc"
                :class="{ 'is-dimmed': hoveredKey && hoveredKey !== arc.key }"
                @mouseenter="hoveredKey = arc.key"
              >
                <title>{{ arc.label }}：{{ arc.count }} 站（{{ arc.sharePct }}%）· {{ arc.detail }}</title>
              </circle>
            </g>
          </svg>

          <div class="donut-center" aria-hidden="true">
            <strong
              class="donut-total"
              :style="hoveredSegment ? { color: hoveredSegment.color } : undefined"
            >
              {{ hoveredSegment ? hoveredSegment.count : overview.total }}
            </strong>
            <span class="donut-sub">
              {{ hoveredSegment ? `${hoveredSegment.label} ${hoveredSegment.sharePct}%` : '全区站点' }}
            </span>
          </div>
        </div>

        <ul class="legend-list" @mouseleave="hoveredKey = null">
          <li
            v-for="seg in overview.segments"
            :key="seg.key"
            class="legend-row"
            :class="{ 'is-highlighted': hoveredKey === seg.key }"
            :title="`${seg.label} ${seg.count} 站（${seg.sharePct}%）— ${seg.detail}`"
            @mouseenter="hoveredKey = seg.key"
          >
            <span class="legend-left">
              <span class="legend-dot" :style="{ backgroundColor: seg.color }" aria-hidden="true"></span>
              <span class="legend-label">{{ seg.label }}</span>
            </span>
            <span class="legend-right">
              <strong class="legend-count">{{ seg.count }}</strong>
              <span class="legend-share">{{ seg.sharePct }}%</span>
            </span>
          </li>
        </ul>
      </div>

      <footer
        class="overview-footer"
        :title="`当前 ${overview.clockLabel} 在服 ${overview.inServiceCount} 站 / 全区含缓冲共 ${overview.total} 站`"
      >
        <span class="footer-label">在服站点占全区站点</span>
        <strong class="footer-ratio">{{ shareText }}</strong>
      </footer>
    </template>

    <div
      class="card-resize-handle"
      role="separator"
      aria-label="拖拽调节站点监控总览卡片大小"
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
.overview-card {
  --card-scale: 1;
  position: relative;
  /* 按内容自然紧凑定高，避免被左侧弹性栏拉出大片上下留白 */
  flex: 0 0 auto;
  padding: calc(10px * var(--card-scale)) calc(12px * var(--card-scale)) calc(9px * var(--card-scale));
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-card, 12px);
  background: var(--surface-card, #ffffff);
  box-shadow: var(--shadow-card, 0 1px 2px rgba(15, 23, 42, 0.04));
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: calc(8px * var(--card-scale));
  overflow: hidden;
  transition: border-color 0.16s var(--ease-out, ease), box-shadow 0.16s var(--ease-out, ease);
}


.overview-card.is-resizing {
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

/* 签名式仪表时标读数：6px 深青微圆点 + 等宽时刻，替代花哨满圆角胶囊 */
.scope-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: calc(11px * var(--card-scale));
  font-weight: 500;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
  flex-shrink: 0;
}

.scope-pill::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent, #0f766e);
  flex-shrink: 0;
}

.overview-body {
  display: grid;
  grid-template-columns: calc(112px * var(--card-scale)) minmax(0, 1fr);
  align-items: center;
  gap: calc(12px * var(--card-scale));
}

.donut-wrap {
  position: relative;
  width: calc(112px * var(--card-scale));
  height: calc(112px * var(--card-scale));
  margin: 0 auto;
}

.donut-svg {
  width: 100%;
  height: 100%;
  display: block;
}

.donut-arc {
  cursor: pointer;
  transition: opacity 0.16s var(--ease-out, ease);
}

.donut-arc.is-dimmed {
  opacity: 0.32;
}

.donut-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  text-align: center;
}

.donut-total {
  font-size: calc(20px * var(--card-scale));
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.1;
  color: var(--text-primary, #111827);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.donut-sub {
  margin-top: 2px;
  font-size: calc(10px * var(--card-scale));
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
}

.legend-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: calc(5px * var(--card-scale));
}

.legend-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: calc(4px * var(--card-scale)) calc(8px * var(--card-scale));
  border-radius: var(--radius-tag, 6px);
  background: var(--surface-subtle, #f8fafc);
  border: 1px solid transparent;
  cursor: default;
  transition:
    background-color 0.15s var(--ease-out, ease),
    border-color 0.15s var(--ease-out, ease);
}

.legend-row.is-highlighted {
  background: var(--surface-raised, #f1f5f9);
  border-color: var(--border-strong, rgba(15, 23, 42, 0.14));
}

.legend-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.legend-dot {
  width: calc(6px * var(--card-scale));
  height: calc(6px * var(--card-scale));
  border-radius: 50%;
  flex-shrink: 0;
}

.legend-label {
  font-size: calc(11.5px * var(--card-scale));
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
}

.legend-right {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  flex-shrink: 0;
}

.legend-count {
  font-size: calc(12px * var(--card-scale));
  font-weight: 600;
  color: var(--text-primary, #111827);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.legend-share {
  min-width: 34px;
  text-align: right;
  font-size: calc(10.5px * var(--card-scale));
  font-weight: 500;
  color: var(--text-muted, #6b7487);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.overview-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: calc(6px * var(--card-scale));
  border-top: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  font-size: calc(11.5px * var(--card-scale));
  color: var(--text-muted, #6b7487);
}

.footer-ratio {
  font-size: calc(12px * var(--card-scale));
  font-weight: 600;
  color: var(--accent, #0f766e);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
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

.state-box {
  padding: 12px;
  border-radius: var(--radius-control, 8px);
  background: var(--surface-subtle, #f8fafc);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.state-box.is-error {
  background: #fef2f2;
  border: 1px solid #fecaca;
}

.state-msg {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted, #6b7487);
}

.state-box.is-error .state-msg {
  color: #b91c1c;
}

.retry-btn {
  height: 24px;
  padding: 0 8px;
  border: 1px solid #fca5a5;
  border-radius: var(--radius-tag, 6px);
  background: #ffffff;
  font-size: 11px;
  font-weight: 600;
  color: #b91c1c;
  cursor: pointer;
  flex-shrink: 0;
}

@media (max-height: 940px) {
  .overview-card {
    padding: calc(9px * var(--card-scale)) calc(12px * var(--card-scale)) calc(8px * var(--card-scale));
    gap: calc(6px * var(--card-scale));
  }

  .overview-body {
    grid-template-columns: calc(104px * var(--card-scale)) minmax(0, 1fr);
    gap: calc(10px * var(--card-scale));
  }

  .donut-wrap {
    width: calc(104px * var(--card-scale));
    height: calc(104px * var(--card-scale));
  }

  .donut-total {
    font-size: calc(19px * var(--card-scale));
  }

  .legend-list {
    gap: calc(4px * var(--card-scale));
  }

  .legend-row {
    padding: calc(3px * var(--card-scale)) calc(8px * var(--card-scale));
  }

  .overview-footer {
    padding-top: calc(5px * var(--card-scale));
    font-size: calc(11px * var(--card-scale));
  }
}

@media (max-height: 830px) {
  .overview-card {
    padding: calc(8px * var(--card-scale)) calc(10px * var(--card-scale)) calc(7px * var(--card-scale));
    gap: calc(5px * var(--card-scale));
  }

  .card-title {
    font-size: calc(13px * var(--card-scale));
  }

  .overview-body {
    grid-template-columns: calc(86px * var(--card-scale)) minmax(0, 1fr);
    gap: calc(8px * var(--card-scale));
  }

  .donut-wrap {
    width: calc(86px * var(--card-scale));
    height: calc(86px * var(--card-scale));
  }

  .donut-total {
    font-size: calc(18px * var(--card-scale));
  }

  .donut-sub {
    font-size: calc(9.5px * var(--card-scale));
  }

  .legend-list {
    gap: calc(2px * var(--card-scale));
  }

  .legend-row {
    padding: calc(2px * var(--card-scale)) calc(8px * var(--card-scale));
  }

  .legend-label {
    font-size: calc(11px * var(--card-scale));
  }

  .legend-count {
    font-size: calc(11.5px * var(--card-scale));
  }

  .overview-footer {
    padding-top: calc(4px * var(--card-scale));
    font-size: calc(10.5px * var(--card-scale));
  }
}
</style>
