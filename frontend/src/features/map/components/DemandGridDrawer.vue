<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import {
  DAY_TYPE_LABELS,
  TIME_PERIOD_LABELS,
} from '../models/gridDemand.js'

// Atlas × Felt 风格「需求分析」右侧按需滑出网格详情抽屉（336px，自适应内容高度）：
// 1. 仅在选中六边形网格时于右侧滑出（不遮挡地图与右下角图例），集中呈现需求指数 Hero、核心 KPI、格内充电站清单与五类功能占比条；
// 2. 与左侧 DemandLeftIsland 保持统一的 Atlas × Felt 冷色调色板与雾化玻璃层级，并支持左边缘调宽。

const EDITORIAL_CATEGORY_COLORS = {
  residential: 'var(--chart-c1, #2563eb)',
  work: 'var(--chart-c2, #6366f1)',
  commercial: 'var(--chart-c3, #0ea5e9)',
  public_service: 'var(--chart-c4, #14b8a6)',
  leisure: 'var(--chart-c5, #94a3b8)',
}

const props = defineProps({
  selectedGrid: {
    type: Object,
    required: true,
  },
  gridDetail: {
    type: Object,
    default: null,
  },
  demandSnapshot: {
    type: Object,
    default: null,
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  timePeriod: {
    type: String,
    default: 'morning',
  },
})

const emit = defineEmits(['close', 'focus-station'])

// 左边缘调宽
const customWidth = ref(null)
const isResizing = ref(false)
let activeResizeCleanup = null

const drawerStyle = computed(() => (
  customWidth.value != null ? { width: `${customWidth.value}px` } : undefined
))

function startWidthResize(event) {
  if (event.button !== 0) return
  event.preventDefault()
  activeResizeCleanup?.()
  isResizing.value = true
  const startX = event.clientX
  const startW = customWidth.value ?? 336

  function onMove(moveEvent) {
    const nextW = Math.round(Math.max(304, Math.min(448, startW - (moveEvent.clientX - startX))))
    customWidth.value = nextW
  }

  function onStop() {
    isResizing.value = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onStop)
    window.removeEventListener('pointercancel', onStop)
    activeResizeCleanup = null
  }

  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onStop)
  window.addEventListener('pointercancel', onStop)
  activeResizeCleanup = onStop
}

function resetWidth() {
  customWidth.value = null
}

onBeforeUnmount(() => {
  activeResizeCleanup?.()
  activeResizeCleanup = null
})

const demandIndex = computed(() => {
  const val = props.gridDetail?.demandIndex
  return typeof val === 'number' && Number.isFinite(val) ? val : null
})

const districtMean = computed(() => {
  const val = props.demandSnapshot?.districtMeanIndex
  return typeof val === 'number' && Number.isFinite(val) ? val : null
})

const diffFromMeanTone = computed(() => {
  if (demandIndex.value == null || districtMean.value == null) return 'neutral'
  const delta = demandIndex.value - districtMean.value
  if (Math.abs(delta) < 0.2) return 'neutral'
  return delta > 0 ? 'above' : 'below'
})

const diffFromMeanText = computed(() => {
  if (demandIndex.value == null || districtMean.value == null) return '正在计算全区均值对照'
  const delta = demandIndex.value - districtMean.value
  if (Math.abs(delta) < 0.2) return `与全区均值（${districtMean.value.toFixed(1)}）持平`
  return delta > 0
    ? `高于全区均值 +${delta.toFixed(1)}`
    : `低于全区均值 ${delta.toFixed(1)}`
})

const rankText = computed(() => {
  const rank = props.gridDetail?.demandRank
  const total = props.gridDetail?.totalGridCount ?? props.demandSnapshot?.totalGridCount
  if (rank != null && total) return `第 ${rank} / ${total} 格`
  return '排位计算中'
})

const stationList = computed(() => (
  Array.isArray(props.gridDetail?.stations) ? props.gridDetail.stations : []
))

const stationCount = computed(() => (
  Array.isArray(props.gridDetail?.stations) ? props.gridDetail.stations.length : null
))

const estimatedOwners = computed(() => {
  const val = props.gridDetail?.estimatedOwnerScale
  return typeof val === 'number' && Number.isFinite(val) ? val : null
})

const ownersPerStationText = computed(() => {
  const owners = estimatedOwners.value
  const stations = stationCount.value
  if (stations === 0) return '0站空白格'
  if (typeof owners === 'number' && typeof stations === 'number' && stations > 0) {
    return `${(owners / stations).toFixed(1)} 辆/站`
  }
  return '—'
})

const hoveredCatId = ref('')

const totalPoiInBreakdown = computed(() => {
  const rows = props.gridDetail?.categoryBreakdown || []
  return rows.reduce((sum, row) => sum + (row.count || 0), 0)
})

const categoryBreakdown = computed(() => {
  const rows = props.gridDetail?.categoryBreakdown || []
  const total = totalPoiInBreakdown.value
  return rows.map(row => {
    const poiCount = row.count ?? 0
    const poiSharePct = total > 0 ? (poiCount / total) * 100 : 0
    return {
      ...row,
      editorialColor: EDITORIAL_CATEGORY_COLORS[row.id] || row.color || '#2563eb',
      poiCount,
      poiSharePct,
    }
  })
})

const activeCategorySegments = computed(() => (
  categoryBreakdown.value.filter(cat => cat.poiCount > 0)
))

const hoveredCategory = computed(() => (
  hoveredCatId.value
    ? categoryBreakdown.value.find(cat => cat.id === hoveredCatId.value) || null
    : null
))

const periodLabel = computed(() => (
  `${DAY_TYPE_LABELS[props.dayType] || '工作日'} · ${TIME_PERIOD_LABELS[props.timePeriod] || '上午'}`
))
</script>

<template>
  <aside
    class="grid-drawer"
    :class="{ 'is-resizing': isResizing }"
    :style="drawerStyle"
    aria-label="选中六边形网格需求详情抽屉"
  >
    <div
      class="drawer-width-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整右侧抽屉宽度，双击恢复默认"
      title="拖动调整抽屉宽度（双击恢复默认）"
      @pointerdown="startWidthResize"
      @dblclick="resetWidth"
    ></div>

    <header class="drawer-head">
      <div class="drawer-identity">
        <div class="drawer-title-row">
          <span class="hex-chip">
            <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 1.6 12 4.5v5L7 12.4 2 9.5v-5L7 1.6Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
            </svg>
            <span>{{ props.selectedGrid.gridId }}</span>
          </span>
          <span class="dom-badge">{{ props.gridDetail?.dominantZone?.label || '功能均衡区' }}</span>
        </div>
        <p class="drawer-sub">
          {{ periodLabel }} · {{ rankText }}
        </p>
      </div>
      <button
        type="button"
        class="drawer-close-btn"
        aria-label="关闭网格详情抽屉"
        title="关闭详情"
        @click="emit('close')"
      >
        ×
      </button>
    </header>

    <div class="drawer-scroll">
      <!-- 1. 相对需求指数 Hero -->
      <section class="demand-hero">
        <div class="hero-top">
          <span class="hero-caption">
            <svg class="mini-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2.2 10.6V6.8M5.4 10.6V3.4M8.6 10.6V5.2M11.8 10.6V2.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
            </svg>
            <span>相对需求指数</span>
          </span>
          <span class="rank-pill">{{ rankText }}</span>
        </div>

        <div class="hero-main">
          <strong class="hero-score">
            {{ demandIndex != null ? demandIndex.toFixed(1) : '—' }}
            <small>/ 100</small>
          </strong>
          <span class="hero-diff" :class="`is-${diffFromMeanTone}`">{{ diffFromMeanText }}</span>
        </div>

        <div class="hero-bar" aria-hidden="true">
          <span class="hero-bar-fill" :style="{ width: `${Math.min(100, Math.max(0, demandIndex || 0))}%` }"></span>
          <span
            v-if="districtMean != null"
            class="hero-mean-mark"
            :style="{ left: `${Math.min(100, Math.max(0, districtMean))}%` }"
            :title="`全区均值 ${districtMean.toFixed(1)}`"
          ></span>
        </div>
      </section>

      <!-- 2. 2×2 符号化核心指标 -->
      <section class="drawer-section">
        <dl class="grid-metrics">
          <div class="metric-item">
            <span class="metric-sym" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="5.5" r="2.6" stroke="currentColor" stroke-width="1.3" />
                <path d="M3 13a5 5 0 0 1 10 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </span>
            <div class="metric-content">
              <dt>估算车主</dt>
              <dd>{{ estimatedOwners != null ? `${estimatedOwners.toFixed(1)} 辆` : '—' }}</dd>
            </div>
          </div>

          <div class="metric-item">
            <span class="metric-sym" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none">
                <path d="M9.1 2.2 4.2 9h3.5l-.8 4.8L11.8 7H8.3l.8-4.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
              </svg>
            </span>
            <div class="metric-content">
              <dt>格内充电站</dt>
              <dd>{{ stationCount != null ? `${stationCount} 处` : '—' }}</dd>
            </div>
          </div>

          <div class="metric-item">
            <span class="metric-sym" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none">
                <path d="M2.6 11a5.8 5.8 0 1 1 10.8 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
                <path d="M8 10.6 10.8 7" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
              </svg>
            </span>
            <div class="metric-content">
              <dt>站均服务压力</dt>
              <dd>{{ ownersPerStationText }}</dd>
            </div>
          </div>

          <div class="metric-item">
            <span class="metric-sym" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none">
                <path d="M8 2a4.3 4.3 0 0 0-4.3 4.3c0 3 4.3 7.5 4.3 7.5s4.3-4.5 4.3-7.5A4.3 4.3 0 0 0 8 2Z" stroke="currentColor" stroke-width="1.3" />
                <circle cx="8" cy="6.3" r="1.4" stroke="currentColor" stroke-width="1.2" />
              </svg>
            </span>
            <div class="metric-content">
              <dt>活跃 POI</dt>
              <dd>{{ props.gridDetail?.poiCount != null ? `${props.gridDetail.poiCount} 处` : '—' }}</dd>
            </div>
          </div>
        </dl>
      </section>

      <!-- 3. 格内充电站清单（支持一键十字准星定位） -->
      <section class="drawer-section">
        <div class="section-head">
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7.8 1.6 3.6 7.5h3.1l-.5 4.9 4.2-5.9H7.3l.5-4.9Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
            </svg>
            <span>格内充电站</span>
          </h3>
          <span class="section-meta">共 {{ stationList.length }} 处</span>
        </div>

        <div v-if="stationList.length === 0" class="empty-note">
          当前六边形内暂无已登记充电站（需求供给空白格）。
        </div>
        <ul v-else class="station-list" role="list">
          <li
            v-for="st in stationList.slice(0, 6)"
            :key="st.id || st.name"
            class="station-row"
          >
            <div class="st-info">
              <strong class="st-name" :title="st.name">{{ st.name }}</strong>
              <span class="st-sub">
                {{ st.installedPowerKw != null ? `${Math.round(st.installedPowerKw)} kW` : '功率待补' }}
                · {{ st.gunCount != null ? `${st.gunCount} 枪` : (((st.dcGuns ?? 0) + (st.acGuns ?? 0)) > 0 ? `${(st.dcGuns ?? 0) + (st.acGuns ?? 0)} 枪` : (st.chargeType || '充电站')) }}
              </span>
            </div>
            <button
              type="button"
              class="locate-btn"
              title="在地图中定位该充电站"
              aria-label="定位该充电站"
              @click="emit('focus-station', st)"
            >
              <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="4.5" stroke="currentColor" stroke-width="1.3" />
                <circle cx="8" cy="8" r="1.4" fill="currentColor" />
                <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </button>
          </li>
        </ul>
      </section>

      <!-- 4. 五类功能构成：100% 胶囊分段占比条 + 交互式标签矩阵 -->
      <section v-if="categoryBreakdown.length > 0" class="drawer-section">
        <div class="section-head">
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 2.2 12 4.9 7 7.6 2 4.9 7 2.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
              <path d="M2.2 7.8 7 10.4l4.8-2.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
            </svg>
            <span>五类功能构成</span>
          </h3>
          <span class="section-meta">
            <template v-if="hoveredCategory">
              {{ hoveredCategory.label }} · {{ hoveredCategory.poiCount }} 处（{{ hoveredCategory.poiSharePct.toFixed(0) }}%）
            </template>
            <template v-else>
              {{ totalPoiInBreakdown > 0 ? `共 ${totalPoiInBreakdown} 处 POI` : '暂无 POI' }}
            </template>
          </span>
        </div>

        <div
          v-if="activeCategorySegments.length > 0"
          class="mix-stack-bar"
          role="img"
          :aria-label="`格内五类功能占比条，共 ${totalPoiInBreakdown} 处 POI`"
        >
          <span
            v-for="seg in activeCategorySegments"
            :key="seg.id"
            class="mix-stack-seg"
            :class="{
              'is-hovered': hoveredCatId === seg.id,
              'is-dimmed': hoveredCatId && hoveredCatId !== seg.id,
            }"
            :style="{
              flexGrow: seg.poiCount,
              backgroundColor: seg.editorialColor,
            }"
            :title="`${seg.label}：${seg.poiCount} 处（${seg.poiSharePct.toFixed(1)}%）`"
            @mouseenter="hoveredCatId = seg.id"
            @mouseleave="hoveredCatId = ''"
          ></span>
        </div>
        <div v-else class="mix-stack-empty" aria-hidden="true"></div>

        <div class="mix-chip-grid" role="list" aria-label="五类功能构成明细">
          <div
            v-for="cat in categoryBreakdown"
            :key="cat.id"
            role="listitem"
            class="mix-chip"
            :class="{
              'is-hovered': hoveredCatId === cat.id,
              'is-dimmed': hoveredCatId && hoveredCatId !== cat.id,
              'is-zero': cat.poiCount === 0,
            }"
            @mouseenter="hoveredCatId = cat.id"
            @mouseleave="hoveredCatId = ''"
          >
            <span class="mix-chip-swatch" :style="{ backgroundColor: cat.editorialColor }"></span>
            <span class="mix-chip-name">{{ cat.label }}</span>
            <strong class="mix-chip-val">{{ cat.poiCount }}</strong>
            <span v-if="cat.poiCount > 0" class="mix-chip-pct">{{ Math.round(cat.poiSharePct) }}%</span>
          </div>
        </div>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.grid-drawer {
  position: absolute;
  top: var(--nav-float-offset, 60px);
  right: 16px;
  height: auto;
  max-height: calc(100% - 226px);
  width: 336px;
  z-index: 21;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  overflow: hidden;
}

.grid-drawer.is-resizing {
  user-select: none;
  border-color: rgba(37, 99, 235, 0.35);
}

.drawer-width-handle {
  position: absolute;
  top: 24px;
  left: 0;
  bottom: 24px;
  width: 5px;
  cursor: ew-resize;
  z-index: 4;
}

.drawer-width-handle:hover {
  background: rgba(37, 99, 235, 0.2);
}

.drawer-head {
  padding: 12px 13px 10px 15px;
  border-bottom: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  background: transparent;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.drawer-identity {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.drawer-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
}

.hex-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7.5px;
  border-radius: 6px;
  background: rgba(24, 24, 27, 0.06);
  border: 1px solid rgba(24, 24, 27, 0.08);
  color: var(--text-primary, #18181b);
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.hex-chip svg {
  width: 12px;
  height: 12px;
}

.dom-badge {
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
  border: 1px solid rgba(15, 23, 42, 0.07);
  font-size: 10px;
  font-weight: 600;
  color: var(--text-secondary, #4b5565);
}

.drawer-sub {
  margin: 0;
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.drawer-close-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #94a3b8;
  font-size: 16px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.drawer-close-btn:hover {
  background: rgba(15, 23, 42, 0.06);
  color: #111827;
}

.drawer-scroll {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 11px 14px 13px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.demand-hero {
  padding: 2px 0 4px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.hero-top,
.hero-main {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.hero-caption {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary, #52525b);
}

.mini-sym {
  width: 11px;
  height: 11px;
  color: var(--text-muted, #71717a);
}

.rank-pill {
  padding: 1.5px 6px;
  border-radius: 5px;
  background: rgba(24, 24, 27, 0.055);
  color: var(--text-secondary, #52525b);
  font-size: 10px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.hero-score {
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.03em;
  color: var(--text-primary, #18181b);
  font-variant-numeric: tabular-nums;
  line-height: 1.05;
}

.hero-score small {
  margin-left: 2px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #71717a);
}

.hero-diff {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text-secondary, #52525b);
  font-variant-numeric: tabular-nums;
}

.hero-diff.is-above {
  color: var(--accent, #2563eb);
}

.hero-bar {
  position: relative;
  height: 4px;
  border-radius: 999px;
  background: rgba(24, 24, 27, 0.085);
}

.hero-bar-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--accent, #2563eb);
  transition: width 0.22s ease;
}

.hero-mean-mark {
  position: absolute;
  top: -2.5px;
  width: 1.5px;
  height: 9px;
  border-radius: 1px;
  background: rgba(24, 24, 27, 0.42);
}

.drawer-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--felt-border-subtle, rgba(24, 24, 27, 0.065));
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.section-title {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary, #18181b);
}

.sec-sym {
  width: 12.5px;
  height: 12.5px;
  color: var(--text-muted, #71717a);
}

.section-meta {
  font-size: 10px;
  color: var(--text-muted, #71717a);
  font-variant-numeric: tabular-nums;
}

.grid-metrics {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
}

.metric-item {
  min-width: 0;
  display: flex;
  align-items: flex-start;
  gap: 7px;
}

.metric-sym {
  width: 15px;
  height: 15px;
  margin-top: 2px;
  flex-shrink: 0;
  color: var(--text-muted, #71717a);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.metric-sym svg {
  width: 14px;
  height: 14px;
}

.metric-content {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1.5px;
}

.metric-content dt {
  font-size: 10px;
  line-height: 1.25;
  color: var(--text-muted, #71717a);
}

.metric-content dd {
  margin: 0;
  font-size: 12px;
  line-height: 1.3;
  font-weight: 600;
  color: var(--text-primary, #18181b);
  font-variant-numeric: tabular-nums;
}

.empty-note {
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
}

.station-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 226px;
  overflow-y: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.station-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
}

.st-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.st-name {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.st-sub {
  font-size: 9.8px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.locate-btn {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 6px;
  border: 1px solid rgba(37, 99, 235, 0.22);
  background: rgba(239, 246, 255, 0.85);
  color: #2563eb;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.locate-btn:hover {
  background: #dbeafe;
}

.locate-btn svg {
  width: 13px;
  height: 13px;
}

/* 五类功能构成：100% 胶囊分段占比条 + 交互式轻量标签矩阵 */
.mix-stack-bar {
  display: flex;
  align-items: stretch;
  gap: 2.5px;
  height: 10px;
  padding: 1.5px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.055);
}

.mix-stack-seg {
  flex: 1 1 0;
  min-width: 7px;
  border-radius: 999px;
  cursor: pointer;
  transition: transform 0.16s ease, opacity 0.16s ease, filter 0.16s ease;
}

.mix-stack-seg.is-hovered {
  transform: scaleY(1.22);
  filter: saturate(1.12);
}

.mix-stack-seg.is-dimmed {
  opacity: 0.3;
}

.mix-stack-empty {
  height: 8px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
}

.mix-chip-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.mix-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3.5px 8px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.075);
  background: var(--felt-card, rgba(255, 255, 255, 0.56));
  font-size: 10.5px;
  line-height: 1.2;
  color: #334155;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, opacity 0.14s ease, transform 0.14s ease;
}

.mix-chip.is-hovered,
.mix-chip:hover {
  background: rgba(255, 255, 255, 0.92);
  border-color: rgba(37, 99, 235, 0.32);
  transform: translateY(-0.5px);
}

.mix-chip.is-dimmed {
  opacity: 0.42;
}

.mix-chip.is-zero {
  opacity: 0.52;
  background: rgba(255, 255, 255, 0.32);
}

.mix-chip-swatch {
  width: 7px;
  height: 7px;
  border-radius: 2.5px;
  flex-shrink: 0;
}

.mix-chip-name {
  font-weight: 500;
  color: #334155;
}

.mix-chip-val {
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.mix-chip-pct {
  font-size: 9.8px;
  font-weight: 600;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}
</style>
