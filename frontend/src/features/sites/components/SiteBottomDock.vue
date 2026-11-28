<script setup>
import { computed, ref } from 'vue'
import { useResizableCard } from '../../service/composables/useResizableCard.js'

// Atlas × Felt 风格「新增选址」底部双形态悬浮「空间覆盖与公平性」面板（高 48px ⇄ 208px 展开态）：
// 1. 形态 A（默认）：48px 居中悬浮摘要胶囊（方案快捷切换 + 10 分覆盖变化 + 一键展开）；
// 2. 形态 B（展开）：去除旧版冗余多行对比表与右侧踏勘大框，直接横向呈现四列「空间覆盖与公平性对比」编辑风核心卡片
//    （10 分钟覆盖率 + 盲区清零进展 + 全区平均车程 + 空间公平度 Gini），点击顶栏方案胶囊即时联动刷新。

const props = defineProps({
  zoneCode: {
    type: String,
    default: '魏都全区',
  },
  scenarioSummary: {
    type: String,
    default: '工作日上午',
  },
  plans: {
    type: Array,
    default: () => [],
  },
  activePlan: {
    type: Object,
    default: null,
  },
  spatialImpact: {
    type: Object,
    default: null,
  },
  maxStations: {
    type: Number,
    default: 2,
  },
  hasRightDrawer: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits([
  'select-plan',
  'generate-plan',
  'change-max-stations',
])

function stepBudget(delta) {
  const next = Math.max(1, Math.min(5, props.maxStations + delta))
  if (next !== props.maxStations) emit('change-max-stations', next)
}

const cardRef = ref(null)
const expanded = ref(false)

const {
  isResizing,
  resizableStyle,
  startResize,
  resetSize,
} = useResizableCard({
  cardRef,
  baseWidth: 760,
  baseHeight: 208,
  minHeight: 184,
  maxHeight: 300,
  invertY: true,
})

const evalData = computed(() => props.activePlan?.evaluation || null)

const spatial = computed(() => {
  if (props.spatialImpact) return props.spatialImpact
  const ev = evalData.value
  if (!ev) return null
  return {
    beforeCoveragePct: ev.baselineCoveragePct ?? 0,
    afterCoveragePct: ev.planCoveragePct ?? 0,
    gainPctPoints: ev.gainPctPoints ?? 0,
    baselineBlindCount: (ev.newlyCoveredGridCount ?? 0) + (ev.uncoveredGridCount ?? 0),
    afterBlindCount: ev.uncoveredGridCount ?? 0,
    newlyCoveredGridCount: ev.newlyCoveredGridCount ?? 0,
    beforeAvgMinutes: null,
    afterAvgMinutes: null,
    avgMinutesDrop: 0,
    improvedGridCount: 0,
    beforeGini: 0,
    afterGini: 0,
    giniDelta: 0,
    equityImproved: false,
    highDemandZeroImproved: 0,
  }
})

const coverageSegments = computed(() => {
  const s = spatial.value
  if (!s) return { basePct: 0, gainPct: 0 }
  const basePct = Math.max(0, Math.min(100, s.beforeCoveragePct || 0))
  const afterPct = Math.max(basePct, Math.min(100, s.afterCoveragePct || basePct))
  return {
    basePct,
    gainPct: Math.max(0, afterPct - basePct),
  }
})

const blindClearedPct = computed(() => {
  const s = spatial.value
  if (!s || !s.baselineBlindCount) return 0
  return Math.min(100, Math.round((s.newlyCoveredGridCount / s.baselineBlindCount) * 100))
})

const giniStatusText = computed(() => {
  const delta = spatial.value?.giniDelta
  if (typeof delta !== 'number' || !Number.isFinite(delta)) return '基本持平'
  if (delta <= -0.001) return `改善 ${Math.abs(delta).toFixed(3)}`
  if (delta >= 0.001) return `+${delta.toFixed(3)}`
  return '基本持平'
})
</script>

<template>
  <!-- 形态 A（默认）：48px 居中 Felt 雾化悬浮方案胶囊 -->
  <section
    v-if="!expanded"
    class="floating-site-dock"
    aria-label="新增选址方案摘要悬浮条"
  >
    <span class="dock-zone-pill">{{ props.zoneCode }}</span>

    <div class="dock-plan-pills" role="tablist" aria-label="快捷切换建设方案">
      <button
        v-for="plan in props.plans.slice(0, 4)"
        :key="plan.key"
        type="button"
        role="tab"
        class="dock-plan-btn"
        :class="{ 'is-active': props.activePlan?.key === plan.key }"
        :aria-selected="props.activePlan?.key === plan.key"
        @click="emit('select-plan', plan.key)"
      >
        {{ plan.shortLabel }}
      </button>
    </div>

    <div v-if="evalData" class="dock-metrics">
      <span class="dock-cov">
        {{ evalData.baselineCoveragePct.toFixed(1) }}% →
        <strong>{{ evalData.planCoveragePct.toFixed(1) }}%</strong>
      </span>
      <span class="dock-gain" :class="{ 'is-zero': evalData.gainPctPoints <= 0 }">
        +{{ evalData.gainPctPoints.toFixed(1) }}% · 补{{ evalData.newlyCoveredGridCount }}格
      </span>
    </div>

    <button
      type="button"
      class="dock-expand-btn"
      @click="expanded = true"
    >
      <span>覆盖与公平</span>
      <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M2.5 7.5 6 4l3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  </section>

  <!-- 形态 B（展开）：横向四列「空间覆盖与公平性对比」Felt 悬浮看板 -->
  <section
    v-else
    ref="cardRef"
    class="site-dock-card"
    :class="{ 'is-resizing': isResizing, 'has-right-drawer': props.hasRightDrawer }"
    :style="resizableStyle"
    aria-label="空间覆盖与公平性对比面板"
  >
    <div
      class="top-resize-strip"
      role="separator"
      aria-orientation="horizontal"
      aria-label="拖动调整底部看板高度，双击恢复默认"
      title="拖动调整面板高度（双击恢复默认）"
      @pointerdown="startResize"
      @dblclick="resetSize"
    >
      <span class="top-resize-pill"></span>
    </div>

    <header class="dock-head">
      <div class="head-left">
        <h3 class="dock-title">空间覆盖与公平性</h3>
        <div class="head-plan-pills" role="tablist" aria-label="切换对比建设方案">
          <button
            v-for="plan in props.plans.slice(0, 5)"
            :key="`exp-${plan.key}`"
            type="button"
            role="tab"
            class="head-plan-btn"
            :class="{ 'is-active': props.activePlan?.key === plan.key }"
            :aria-selected="props.activePlan?.key === plan.key"
            @click="emit('select-plan', plan.key)"
          >
            <span>{{ plan.shortLabel }}</span>
            <em v-if="plan.isGreedyMatch" class="greedy-dot" title="贪心最优">★</em>
          </button>
        </div>
      </div>

      <div class="head-right">
        <div class="dock-budget-stepper" title="新增预算站数（1–5 站）">
          <button
            type="button"
            class="dbs-btn"
            :disabled="props.maxStations <= 1"
            aria-label="减少新增预算站数"
            @click="stepBudget(-1)"
          >
            −
          </button>
          <span class="dbs-val">{{ props.maxStations }}站</span>
          <button
            type="button"
            class="dbs-btn"
            :disabled="props.maxStations >= 5"
            aria-label="增加新增预算站数"
            @click="stepBudget(1)"
          >
            +
          </button>
        </div>
        <button type="button" class="opt-mini-btn" @click="emit('generate-plan')">
          自动寻优
        </button>
        <button
          type="button"
          class="collapse-dock-btn"
          title="收起为底部悬浮条"
          @click="expanded = false"
        >
          <span>收起</span>
          <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    </header>

    <!-- 四列横向编辑风「空间覆盖与公平性」对比卡片 -->
    <div v-if="spatial" class="spatial-grid">
      <!-- 1. 10 分钟覆盖率 -->
      <article class="sp-card is-primary">
        <div class="sp-head">
          <span class="sp-k">10 分钟覆盖率</span>
          <span class="sp-badge" :class="spatial.gainPctPoints > 0 ? 'is-gain' : 'is-flat'">
            {{ spatial.gainPctPoints > 0 ? `+${spatial.gainPctPoints.toFixed(1)}%` : '持平' }}
          </span>
        </div>
        <div class="sp-val-line">
          <span class="sp-before">{{ spatial.beforeCoveragePct.toFixed(1) }}%</span>
          <span class="sp-arrow">→</span>
          <strong class="sp-after is-blue">{{ spatial.afterCoveragePct.toFixed(1) }}%</strong>
        </div>
        <div class="sp-bar" aria-hidden="true">
          <span class="sp-seg is-base" :style="{ width: `${coverageSegments.basePct}%` }"></span>
          <span class="sp-seg is-gain" :style="{ width: `${coverageSegments.gainPct}%` }"></span>
        </div>
        <span class="sp-sub">{{ props.scenarioSummary }} · 10 分并集去重</span>
      </article>

      <!-- 2. 盲区清零 / 剩余 -->
      <article class="sp-card">
        <div class="sp-head">
          <span class="sp-k">盲区清零进展</span>
          <span class="sp-badge" :class="spatial.newlyCoveredGridCount > 0 ? 'is-gain' : 'is-flat'">
            {{ blindClearedPct > 0 ? `清零 ${blindClearedPct}%` : '待补盲' }}
          </span>
        </div>
        <div class="sp-val-line">
          <strong class="sp-after">补盲 {{ spatial.newlyCoveredGridCount }} 格</strong>
        </div>
        <div class="sp-bar" aria-hidden="true">
          <span class="sp-seg is-emerald" :style="{ width: `${blindClearedPct}%` }"></span>
        </div>
        <span class="sp-sub">盲区网格 {{ spatial.baselineBlindCount }} → {{ spatial.afterBlindCount }} 格</span>
      </article>

      <!-- 3. 全区平均到站车程 -->
      <article class="sp-card">
        <div class="sp-head">
          <span class="sp-k">全区平均车程</span>
          <span class="sp-badge" :class="spatial.avgMinutesDrop > 0 ? 'is-blue' : 'is-flat'">
            {{ spatial.avgMinutesDrop > 0 ? `-${spatial.avgMinutesDrop.toFixed(2)} 分` : '—' }}
          </span>
        </div>
        <div class="sp-val-line">
          <template v-if="spatial.beforeAvgMinutes !== null">
            <span class="sp-before">{{ spatial.beforeAvgMinutes.toFixed(2) }}</span>
            <span class="sp-arrow">→</span>
            <strong class="sp-after">{{ spatial.afterAvgMinutes.toFixed(2) }}<small>分</small></strong>
          </template>
          <strong v-else class="sp-after">—</strong>
        </div>
        <span class="sp-sub">缩短车程惠及 {{ spatial.improvedGridCount }} 个网格</span>
      </article>

      <!-- 4. 空间公平度 Gini -->
      <article class="sp-card">
        <div class="sp-head">
          <span class="sp-k">空间公平 Gini</span>
          <span class="sp-badge" :class="spatial.equityImproved ? 'is-gain' : 'is-flat'">
            {{ giniStatusText }}
          </span>
        </div>
        <div class="sp-val-line">
          <span class="sp-before">{{ spatial.beforeGini.toFixed(3) }}</span>
          <span class="sp-arrow">→</span>
          <strong class="sp-after">{{ spatial.afterGini.toFixed(3) }}</strong>
        </div>
        <span class="sp-sub">高需零站改善 {{ spatial.highDemandZeroImproved }} 格（越低越公平）</span>
      </article>
    </div>

    <footer class="dock-foot">
      <span class="foot-plan">
        当前方案：<strong>{{ props.activePlan?.label || '现状' }}</strong>
        <template v-if="props.activePlan?.siteStatusLabel && props.activePlan.siteStatusLabel !== '—'">
          · {{ props.activePlan.siteStatusLabel }}
        </template>
      </span>
      <span class="foot-note">L01 路网 + 模块一需求直算 · 悬停地图绿环老站查分流详情</span>
    </footer>
  </section>
</template>

<style scoped>
/* ===== 形态 A：底部悬浮摘要胶囊（高 48px） ===== */
.floating-site-dock {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 22;
  height: 48px;
  max-width: min(740px, calc(100% - 420px));
  min-width: 472px;
  padding: 5px 9px;
  border-radius: 14px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  display: flex;
  align-items: center;
  gap: 9px;
}

.dock-zone-pill {
  padding: 3px 8px;
  border-radius: 7px;
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
  flex-shrink: 0;
}

.dock-plan-pills {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.055);
  gap: 2px;
  overflow: hidden;
}

.dock-plan-btn {
  height: 24px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 10.5px;
  font-weight: 500;
  color: #475569;
  cursor: pointer;
  white-space: nowrap;
}

.dock-plan-btn.is-active {
  background: rgba(255, 255, 255, 0.92);
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.dock-metrics {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  margin-left: auto;
}

.dock-cov { color: #475569; }
.dock-cov strong { color: #0f172a; }

.dock-gain {
  padding: 1.5px 6px;
  border-radius: 5px;
  background: rgba(5, 150, 105, 0.12);
  color: #047857;
  font-size: 10px;
  font-weight: 600;
}

.dock-gain.is-zero {
  background: rgba(15, 23, 42, 0.055);
  color: #64748b;
}

.dock-expand-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid rgba(37, 99, 235, 0.2);
  background: rgba(37, 99, 235, 0.08);
  color: #2563eb;
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}

.dock-expand-btn:hover { background: rgba(37, 99, 235, 0.15); }
.dock-expand-btn svg { width: 11px; height: 11px; }

/* ===== 形态 B：展开态「空间覆盖与公平性」横向四列看板 ===== */
.site-dock-card {
  position: absolute;
  left: 344px;
  right: 204px;
  bottom: 14px;
  height: 208px;
  z-index: 23;
  border-radius: 16px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface-strong, rgba(252, 253, 255, 0.8));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  padding: 5px 14px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: hidden;
  transition: right 0.16s ease;
}

.site-dock-card.has-right-drawer {
  right: 408px;
}

.site-dock-card.is-resizing {
  user-select: none;
  border-color: rgba(37, 99, 235, 0.38);
}

.top-resize-strip {
  height: 7px;
  margin-top: -2px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: ns-resize;
  flex-shrink: 0;
}

.top-resize-pill {
  width: 34px;
  height: 3px;
  border-radius: 999px;
  background: rgba(100, 116, 139, 0.32);
}

.top-resize-strip:hover .top-resize-pill { background: #2563eb; }

.dock-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  flex-shrink: 0;
}

.head-left,
.head-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dock-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 700;
  color: #0f172a;
  white-space: nowrap;
}

.head-plan-pills {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.055);
  gap: 2px;
  overflow-x: auto;
  scrollbar-width: none;
}

.head-plan-btn {
  height: 21px;
  padding: 0 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
  cursor: pointer;
}

.head-plan-btn.is-active {
  background: rgba(255, 255, 255, 0.94);
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.greedy-dot {
  font-style: normal;
  font-size: 9px;
  color: #2563eb;
}

.opt-mini-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: 7px;
  border: none;
  background: #2563eb;
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.opt-mini-btn:hover { background: #1d4ed8; }

.collapse-dock-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.085);
  background: var(--felt-card, rgba(255, 255, 255, 0.56));
  font-size: 10.5px;
  font-weight: 500;
  color: #475569;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  cursor: pointer;
}

.collapse-dock-btn:hover {
  background: rgba(255, 255, 255, 0.9);
  color: #0f172a;
}

.collapse-dock-btn svg { width: 11px; height: 11px; }

/* 四列横向空间覆盖与公平性对比卡 */
.spatial-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.sp-card {
  padding: 9px 10px;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: var(--felt-card, rgba(255, 255, 255, 0.6));
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 5px;
  min-width: 0;
}

.sp-card.is-primary {
  background: rgba(239, 246, 255, 0.72);
  border-color: rgba(37, 99, 235, 0.18);
}

.sp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.sp-k {
  font-size: 10px;
  font-weight: 600;
  color: #475569;
  white-space: nowrap;
}

.sp-badge {
  padding: 1px 5.5px;
  border-radius: 999px;
  font-size: 9.2px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.sp-badge.is-gain {
  background: rgba(5, 150, 105, 0.13);
  color: #047857;
}

.sp-badge.is-blue {
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
}

.sp-badge.is-flat {
  background: rgba(15, 23, 42, 0.06);
  color: #64748b;
}

.sp-val-line {
  display: flex;
  align-items: baseline;
  gap: 4px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sp-before {
  font-size: 12px;
  font-weight: 500;
  color: #64748b;
}

.sp-arrow {
  font-size: 11px;
  color: #94a3b8;
}

.sp-after {
  font-size: 16.5px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: #0f172a;
  line-height: 1.1;
}

.sp-after.is-blue { color: #2563eb; }

.sp-after small {
  margin-left: 2px;
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
}

.sp-bar {
  display: flex;
  height: 5px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.08);
  overflow: hidden;
  gap: 1.5px;
}

.sp-seg {
  display: block;
  height: 100%;
  border-radius: 999px;
  transition: width 0.22s ease;
}

.sp-seg.is-base { background: #14b8a6; }
.sp-seg.is-gain { background: #2563eb; }
.sp-seg.is-emerald { background: #059669; }

.sp-sub {
  font-size: 9.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dock-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 5px;
  border-top: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  font-size: 10px;
  color: #64748b;
  flex-shrink: 0;
}

.foot-plan {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.foot-plan strong { color: #0f172a; }

.foot-note {
  color: #94a3b8;
  white-space: nowrap;
  flex-shrink: 0;
}

.dock-budget-stepper {
  height: 24px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.85);
  display: inline-flex;
  align-items: center;
  overflow: hidden;
  font-size: 10.5px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.dbs-btn {
  width: 20px;
  height: 100%;
  border: none;
  background: transparent;
  color: #475569;
  font-size: 12px;
  cursor: pointer;
}

.dbs-btn:hover:not(:disabled) { background: rgba(15, 23, 42, 0.06); color: #0f172a; }
.dbs-btn:disabled { opacity: 0.35; cursor: not-allowed; }
.dbs-val { padding: 0 4px; }
</style>
