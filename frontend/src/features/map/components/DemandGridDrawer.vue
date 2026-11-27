<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import {
  DAY_TYPE_LABELS,
  getDistrictHourlyDemandCurve,
  getGridHourlyDemandCurve,
  TIME_PERIOD_LABELS,
} from '../models/gridDemand.js'

// Atlas × Felt 风格「需求分析」右侧按需滑出网格详情抽屉（336px，以 Atlas 蓝 #2563eb 为主色）：
// 1. 仅在选中六边形网格时于右侧滑出（不遮挡地图与右下角图例），集中呈现需求指数 Hero、核心 KPI、格内充电站清单、五类功能构成与格内 24h 需求微图；
// 2. 与服务监控右侧 ServiceStationDrawer 保持完全一致的悬浮抽屉视觉语法与左边缘调宽能力。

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

const emit = defineEmits(['close', 'focus-station', 'open-full-24h'])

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

const categoryBreakdown = computed(() => {
  const rows = props.gridDetail?.categoryBreakdown || []
  const maxPoi = Math.max(1, ...rows.map(r => r.count || 0))
  return rows.map(row => ({
    ...row,
    poiCount: row.count ?? 0,
    barPct: (row.count || 0) > 0 ? Math.max(6, Math.round((row.count / maxPoi) * 100)) : 0,
  }))
})

const periodLabel = computed(() => (
  `${DAY_TYPE_LABELS[props.dayType] || '工作日'} · ${TIME_PERIOD_LABELS[props.timePeriod] || '上午'}`
))

// 格内 24h 需求微图
const SPARK_W = 296
const SPARK_H = 52
const SPARK_PAD = 6

const sparkCurve = computed(() => (
  props.gridDetail?.poisLoaded
    ? getGridHourlyDemandCurve(props.gridDetail, props.dayType)
    : getDistrictHourlyDemandCurve(props.dayType)
))

const sparkPath = computed(() => {
  const hours = sparkCurve.value?.hours || []
  const yMax = Math.max(0.01, sparkCurve.value?.yMaxHundreds || 1)
  return hours
    .map((h, idx) => {
      const x = SPARK_PAD + (idx / 23) * (SPARK_W - SPARK_PAD * 2)
      const y = SPARK_PAD + (1 - Math.min(1, Math.max(0, h.totalHundreds / yMax))) * (SPARK_H - SPARK_PAD * 2)
      return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`
    })
    .join(' ')
})

const sparkAreaPath = computed(() => {
  if (!sparkPath.value) return ''
  const bottomY = SPARK_H - SPARK_PAD
  return `${sparkPath.value} L ${(SPARK_W - SPARK_PAD).toFixed(1)} ${bottomY} L ${SPARK_PAD} ${bottomY} Z`
})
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
          <span class="hero-diff">{{ diffFromMeanText }}</span>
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

      <!-- 4. 五类功能区分布 -->
      <section v-if="categoryBreakdown.length > 0" class="drawer-section">
        <div class="section-head">
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 2.2 12 4.9 7 7.6 2 4.9 7 2.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
              <path d="M2.2 7.8 7 10.4l4.8-2.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
            </svg>
            <span>五类功能构成</span>
          </h3>
          <span class="section-meta">POI 数量</span>
        </div>

        <div class="cat-bars">
          <div v-for="cat in categoryBreakdown" :key="cat.id" class="cat-row">
            <span class="cat-label">
              <i class="cat-dot" :style="{ backgroundColor: cat.color }"></i>
              <span>{{ cat.label }}</span>
            </span>
            <div class="cat-track">
              <span class="cat-fill" :style="{ width: `${cat.barPct}%`, backgroundColor: cat.color }"></span>
            </div>
            <strong class="cat-count">{{ cat.poiCount }}</strong>
          </div>
        </div>
      </section>

      <!-- 5. 格内 24h 需求微图 -->
      <section class="drawer-section">
        <div class="section-head">
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M1.8 9.8 4.8 6.4 7.4 8.2 12.2 3.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>24h 需求走势</span>
          </h3>
          <button
            type="button"
            class="expand-24h-link"
            @click="emit('open-full-24h')"
          >
            展开完整分析 ↗
          </button>
        </div>

        <div class="spark-card">
          <svg class="spark-svg" :viewBox="`0 0 ${SPARK_W} ${SPARK_H}`" role="img" aria-label="格内 24 小时需求走势微图">
            <path v-if="sparkAreaPath" :d="sparkAreaPath" fill="rgba(37, 99, 235, 0.1)" />
            <path v-if="sparkPath" :d="sparkPath" fill="none" stroke="#2563eb" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </div>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.grid-drawer {
  position: absolute;
  top: 14px;
  right: 58px;
  max-height: calc(100% - 196px);
  width: 336px;
  z-index: 21;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(14px);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 12px 32px rgba(15, 23, 42, 0.11);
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
  border-bottom: 1px solid rgba(15, 23, 42, 0.07);
  background: #ffffff;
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
  padding: 0 8px;
  border-radius: 6px;
  background: #eff6ff;
  border: 1px solid rgba(37, 99, 235, 0.22);
  color: #1d4ed8;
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
  background: #f8fafc;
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
  background: #f1f5f9;
  color: #111827;
}

.drawer-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 11px 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.demand-hero {
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid rgba(37, 99, 235, 0.2);
  background: #eff6ff;
  display: flex;
  flex-direction: column;
  gap: 6px;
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
  gap: 4px;
  font-size: 10px;
  font-weight: 600;
  color: #1d4ed8;
}

.mini-sym {
  width: 11px;
  height: 11px;
}

.rank-pill {
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
  font-size: 9.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.hero-score {
  font-size: 20px;
  font-weight: 700;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}

.hero-score small {
  font-size: 10.5px;
  font-weight: 500;
  color: #64748b;
}

.hero-diff {
  font-size: 10px;
  font-weight: 500;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.hero-bar {
  position: relative;
  height: 5px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.14);
}

.hero-bar-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #6ee7b7 0%, #fde047 52%, #fb923c 82%, #f97316 100%);
}

.hero-mean-mark {
  position: absolute;
  top: -2px;
  width: 1.5px;
  height: 9px;
  background: rgba(15, 23, 42, 0.4);
}

.drawer-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 9px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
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
  color: var(--text-primary, #111827);
}

.sec-sym {
  width: 13px;
  height: 13px;
  color: #2563eb;
}

.section-meta {
  font-size: 10px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.grid-metrics {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px 10px;
}

.metric-item {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
}

.metric-sym {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 6px;
  background: #f1f5f9;
  color: #475569;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.metric-sym svg {
  width: 13px;
  height: 13px;
}

.metric-content dt {
  font-size: 9.5px;
  color: var(--text-muted, #6b7487);
}

.metric-content dd {
  margin: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary, #111827);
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
  background: #f8fafc;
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
  background: #eff6ff;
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

.cat-bars {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.cat-row {
  display: grid;
  grid-template-columns: 74px minmax(0, 1fr) 26px;
  align-items: center;
  gap: 7px;
  font-size: 10px;
}

.cat-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
}

.cat-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.cat-track {
  height: 5px;
  border-radius: 999px;
  background: #e2e8f0;
  overflow: hidden;
}

.cat-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
}

.cat-count {
  text-align: right;
  font-size: 10px;
  color: var(--text-primary, #111827);
  font-variant-numeric: tabular-nums;
}

.expand-24h-link {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 10px;
  font-weight: 600;
  color: #2563eb;
  cursor: pointer;
}

.expand-24h-link:hover {
  text-decoration: underline;
}

.spark-card {
  padding: 6px 8px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: #f8fafc;
}

.spark-svg {
  width: 100%;
  height: 52px;
  display: block;
}
</style>
