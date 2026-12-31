<script setup>
import { computed, onBeforeUnmount, watch } from 'vue'
import { FIVE_G_META } from '../models/twoStepAccess.js'
import { useFloatingTooltip } from '../../../shared/composables/useFloatingTooltip.js'

const props = defineProps({
  detail: { type: Object, default: null },
  allPeriodLocked: { type: Boolean, default: false },
  darkTheme: { type: Boolean, default: false },
})

const emit = defineEmits([
  'close',
  'focus-station',
  'hover-station',
  'jump-to-demand',
  'jump-to-siting',
])

const gMeta = computed(() => FIVE_G_META[props.detail?.gClass || 'G0'] || FIVE_G_META.G0)
const ranking = computed(() => props.detail?.ranking || null)
const inCell = computed(() => props.detail?.inCell || null)

const KPI_TIPS = {
  sat: '保障率 Sat_i：10 分钟车程内按截断高斯衰减加权计算的总供需匹配度（0–100%）。全区排位仅统计有效网格（剔除 G0 缺失格），同分采用竞争并列排名。',
  capacity: '格内服务能力：当前六边形边界内所有在服充电站在本时段（6 小时）合计可承接的有效充电车辆数（已计入有效枪数、额定功率、同时使用系数、配变上限与可靠度折减）。',
  demand: '时段需求：当前情景（或全 8 情景加权）下该六边形网格在 6 小时内预计产生的充电需求总量（辆）。',
  gap: '真实缺口 Gap_i：10 分钟可达在服站点实际无法承接的剩余充电需求（辆），0.0 表示当前时段基本满足。',
  self: '本地自给率：格内服务能力 ÷ 时段需求。≥100% 表示格内供给富余并可向周边输出；0% 表示格内无在服站，完全依赖邻格跨界承接或属于盲区。',
}

const {
  activeKey: activeKpiTipKey,
  tipStyle: kpiTipStyle,
  showTip: showSharedKpiTip,
  hideTip: hideKpiTip,
} = useFloatingTooltip({ width: 248, delayMs: 260, gap: 10, topMin: 64, bottomReserve: 110 })

function showKpiTip(key, event) {
  if (!KPI_TIPS[key]) return
  showSharedKpiTip(key, event, KPI_TIPS[key])
}

function channelTierClass(pct) {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return ''
  if (pct >= 85) return 'is-healthy'
  if (pct >= 60) return 'is-fair'
  if (pct >= 30) return 'is-weak'
  return 'is-critical'
}

function satToneClass(pct) {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return 'is-muted'
  if (pct >= 85) return 'is-healthy'
  if (pct >= 60) return 'is-fair'
  if (pct >= 30) return 'is-weak'
  return 'is-critical'
}

function fmtNum(val, digits = 1, suffix = '') {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—'
  return `${val.toFixed(digits)}${suffix}`
}

function fmtDelta(delta) {
  if (typeof delta !== 'number' || !Number.isFinite(delta)) return ''
  if (Math.abs(delta) < 0.05) return '持平中位'
  return `${delta > 0 ? '+' : ''}${delta.toFixed(1)}pp`
}

function formatChannelLedger(demand, served, gap) {
  if (demand != null && served != null && gap != null) {
    return `需 ${demand.toFixed(1)} · 承 ${served.toFixed(1)} · 缺 ${gap.toFixed(1)}`
  }
  if (gap != null) return `通道缺口 ${gap.toFixed(1)} 辆`
  return '供需明细待核'
}

const bulletSatWidth = computed(() => {
  const pct = props.detail?.satisfactionPct
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '0%'
  return `${Math.max(0, Math.min(100, pct))}%`
})

const bulletMedianLeft = computed(() => {
  const pct = ranking.value?.districtMedianSatPct
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return null
  return `${Math.max(0, Math.min(100, pct))}%`
})

const inCellCapacityCard = computed(() => {
  const cell = inCell.value
  if (!cell || !cell.stationsLoaded) {
    return {
      value: '待核',
      unit: '',
      badge: '站表未就绪',
      sub: '等待格内站点能力核算',
      isMissing: true,
    }
  }
  if (cell.inCellStationCount === 0) {
    return {
      value: '0.0',
      unit: '辆',
      badge: '格内 0 站',
      sub: (props.detail?.reachableStationCount ?? 0) > 0 ? '由周边站跨格供给' : '格内与周边均无可用站',
      isMissing: false,
    }
  }
  if (cell.inCellCapacityVehicles == null) {
    return {
      value: '待核',
      unit: '',
      badge: `格内 ${cell.inCellStationCount} 站`,
      sub: '枪数或营业字段缺失（null ≠ 0）',
      isMissing: true,
    }
  }
  const dcStr = cell.inCellDcCapacityVehicles != null ? cell.inCellDcCapacityVehicles.toFixed(1) : '—'
  const acStr = cell.inCellAcCapacityVehicles != null ? cell.inCellAcCapacityVehicles.toFixed(1) : '—'
  const unknownNote = cell.inCellUnknownCapacityCount > 0 ? ` · ${cell.inCellUnknownCapacityCount}站待核` : ''
  return {
    value: cell.inCellCapacityVehicles.toFixed(1),
    unit: '辆',
    badge: `格内 ${cell.inCellStationCount} 站`,
    sub: `DC ${dcStr} · AC ${acStr}${unknownNote}`,
    isMissing: false,
  }
})

const selfSufficiencyCell = computed(() => {
  const d = props.detail
  const pct = d?.localSelfSufficiencyPct
  if (d?.demandVehicles === 0) {
    return { value: '—', label: '无需求', tone: 'is-muted' }
  }
  if (typeof pct !== 'number' || !Number.isFinite(pct)) {
    return { value: '—', label: '自给待核', tone: 'is-muted' }
  }
  const text = `${Math.round(pct)}%`
  if (pct >= 100) return { value: text, label: '本地富余', tone: 'is-healthy' }
  if (pct > 0) return { value: text, label: '本地不足', tone: 'is-warn' }
  if ((d?.reachableStationCount ?? 0) > 0) return { value: '0%', label: '跨格承接', tone: 'is-fair' }
  return { value: '0%', label: '纯盲区', tone: 'is-critical' }
})

const inCellScaleSummary = computed(() => {
  const cell = inCell.value
  if (!cell || !cell.stationsLoaded) return '站表加载中'
  if (cell.inCellStationCount === 0) {
    return (props.detail?.reachableStationCount ?? 0) > 0
      ? '0 座（周边跨格承接）'
      : '0 座（无可用供给）'
  }
  const parts = [`${cell.inCellStationCount} 座`]
  if (cell.inCellDcGuns != null || cell.inCellAcGuns != null) {
    parts.push(`快 ${cell.inCellDcGuns ?? 0} · 慢 ${cell.inCellAcGuns ?? 0} 枪`)
  } else if (cell.inCellTotalGuns != null) {
    parts.push(`共 ${cell.inCellTotalGuns} 枪`)
  }
  if (cell.inCellInstalledPowerKw != null) parts.push(`${cell.inCellInstalledPowerKw} kW`)
  return parts.join(' · ')
})

const inCellRuntimeRow = computed(() => {
  const cell = inCell.value
  if (!cell || !cell.stationsLoaded) return { text: '站表加载中', isWarn: false }
  if (cell.inCellStationCount === 0) return { text: '格内无在服站', isWarn: false }
  if (cell.inCellAvgLoadPct == null) return { text: '格内负荷待核', isWarn: false }
  const warnCount = cell.inCellOverWarnCount ?? 0
  const warnLabel = warnCount > 0 ? `${warnCount} 站满载` : '0 站警戒'
  return {
    text: `均负荷 ${Math.round(cell.inCellAvgLoadPct)}% · ${warnLabel}`,
    isWarn: warnCount > 0 || cell.inCellAvgLoadPct >= 85,
  }
})

const coreReachRow = computed(() => {
  const d = props.detail
  if (!d || d.reachableStationCount === null) return { text: '路网待核', isBlind: false }
  if (d.reachableStationCount === 0) return { text: '10 分钟路网内无可达站', isBlind: true }
  const parts = []
  if (d.minTravelMinutes != null) parts.push(`最近 ${d.minTravelMinutes.toFixed(1)} 分`)
  if (d.reachable3MinCount != null) parts.push(`3分 ${d.reachable3MinCount}站`)
  if (d.reachable5MinCount != null) parts.push(`5分 ${d.reachable5MinCount}站`)
  return { text: parts.join(' · ') || '—', isBlind: false }
})

const dcLedgerText = computed(() => formatChannelLedger(
  props.detail?.dcDemandVehicles,
  props.detail?.servedDc,
  props.detail?.gapDc,
))

const acLedgerText = computed(() => formatChannelLedger(
  props.detail?.acDemandVehicles,
  props.detail?.servedAc,
  props.detail?.gapAc,
))

watch(
  () => props.detail?.gridId || '',
  () => {
    hideKpiTip()
  },
)

onBeforeUnmount(() => {
  hideKpiTip()
})
</script>

<template>
  <aside
    v-if="props.detail"
    class="sgc-drawer"
    :class="{ 'is-dark': props.darkTheme }"
    aria-label="网格保障与格内服务能力检视器"
  >
    <header class="sgc-head">
      <div class="sgc-title-row">
        <span class="sgc-hex-chip">
          <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M7 1.6 12 4.5v5L7 12.4 2 9.5v-5L7 1.6Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
          </svg>
          <span>{{ props.detail.gridId }}</span>
        </span>
        <span class="sgc-g-badge" :style="{ backgroundColor: gMeta.badgeBg, color: gMeta.badgeText, borderColor: gMeta.badgeBorder }">
          {{ props.detail.gSubLabel || `${props.detail.gClass} · ${gMeta.shortLabel || gMeta.label}` }}
        </span>
        <span v-if="props.allPeriodLocked" class="sgc-lock-chip">全时段综合</span>
      </div>
      <button type="button" class="sgc-close" aria-label="关闭网格保障详情" @click="emit('close')">✕</button>
    </header>

    <div class="sgc-scroll">
      <div v-if="!props.detail.matrixReady" class="sgc-empty-box" role="status">
        待加载 10 分钟路网矩阵，暂不伪造网格保障率与盲区判定。
      </div>
      <div v-else-if="props.detail.isMissing" class="sgc-empty-box" role="status">
        当前网格缺少有效需求或路网吸附记录（G0 · 数据待核），严守 null ≠ 0，不纳入全区排名。
      </div>

      <template v-else>
        <!-- 1. 对齐需求分析「供需缺口」风格的核心双数字对比卡：保障率数值+排位 vs 格内服务能力 -->
        <section class="sgc-compare-grid" aria-label="保障率与格内服务能力核心对比">
          <div
            class="sgc-compare-card is-hoverable"
            :class="satToneClass(props.detail.satisfactionPct)"
            tabindex="0"
            :aria-describedby="activeKpiTipKey === 'sat' ? 'sgc-kpi-tip' : undefined"
            @mouseenter="showKpiTip('sat', $event)"
            @mouseleave="hideKpiTip"
            @focus="showKpiTip('sat', $event)"
            @blur="hideKpiTip"
          >
            <span class="sgc-card-label">
              <span>保障率 Sat_i</span>
              <span v-if="ranking" class="sgc-rank-mini">第 {{ ranking.satRank }}/{{ ranking.validGridCount }}</span>
            </span>
            <strong class="sgc-card-num is-sat">
              {{ fmtNum(props.detail.satisfactionPct, 1) }}<small v-if="props.detail.satisfactionPct != null">%</small>
            </strong>
            <span v-if="ranking" class="sgc-card-sub">
              高于 {{ ranking.satBetterThanPct }}% · {{ fmtDelta(ranking.deltaVsMedianPct) }}
            </span>
            <span v-else class="sgc-card-sub">10 分钟路网供需匹配</span>
          </div>

          <div
            class="sgc-compare-card is-hoverable"
            tabindex="0"
            :aria-describedby="activeKpiTipKey === 'capacity' ? 'sgc-kpi-tip' : undefined"
            @mouseenter="showKpiTip('capacity', $event)"
            @mouseleave="hideKpiTip"
            @focus="showKpiTip('capacity', $event)"
            @blur="hideKpiTip"
          >
            <span class="sgc-card-label">
              <span>格内服务能力</span>
              <span class="sgc-cap-mini">{{ inCellCapacityCard.badge }}</span>
            </span>
            <strong class="sgc-card-num is-supply" :class="{ 'is-missing': inCellCapacityCard.isMissing }">
              {{ inCellCapacityCard.value }}<small v-if="inCellCapacityCard.unit">{{ inCellCapacityCard.unit }}</small>
            </strong>
            <span class="sgc-card-sub" :title="inCellCapacityCard.sub">{{ inCellCapacityCard.sub }}</span>
          </div>
        </section>

        <!-- 2. 紧凑 Bullet Graph 基准条（保障率相对全区中位与 85% 达标线位置） -->
        <div v-if="ranking" class="sgc-bullet-row" :class="satToneClass(props.detail.satisfactionPct)">
          <div class="sgc-bullet-track" aria-hidden="true">
            <span class="sgc-band is-b1"></span>
            <span class="sgc-band is-b2"></span>
            <span class="sgc-band is-b3"></span>
            <span class="sgc-band is-b4"></span>
            <span class="sgc-bullet-fill" :style="{ width: bulletSatWidth }"></span>
            <span
              v-if="bulletMedianLeft"
              class="sgc-bullet-median"
              :style="{ left: bulletMedianLeft }"
              :title="`全区中位数 ${ranking.districtMedianSatPct}%`"
            ></span>
            <span class="sgc-bullet-target" title="85% 高保障阈值"></span>
          </div>
          <div class="sgc-bullet-meta">
            <span>全区中位 {{ ranking.districtMedianSatPct.toFixed(1) }}% · 均值 {{ ranking.districtMeanSatPct.toFixed(1) }}%</span>
            <span>{{ ranking.satTiedCount > 1 ? `并列 ${ranking.satTiedCount} 格` : '达标线 85%' }}</span>
          </div>
        </div>

        <!-- 3. 对齐需求分析「供需缺口」的三格核心摘要（时段需求 · 真实缺口 · 本地自给率） -->
        <section class="sgc-summary-trio" aria-label="需求、缺口与本地自给摘要">
          <div
            class="sgc-trio-cell is-tip-target"
            tabindex="0"
            :aria-describedby="activeKpiTipKey === 'demand' ? 'sgc-kpi-tip' : undefined"
            @mouseenter="showKpiTip('demand', $event)"
            @mouseleave="hideKpiTip"
            @focus="showKpiTip('demand', $event)"
            @blur="hideKpiTip"
          >
            <strong>{{ fmtNum(props.detail.demandVehicles, 1) }}</strong>
            <span class="sgc-trio-label is-demand">
              <svg class="sgc-trio-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="5.5" r="2.6" stroke="currentColor" stroke-width="1.3" />
                <path d="M3 13a5 5 0 0 1 10 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
              <span>时段需求</span>
            </span>
          </div>

          <div
            class="sgc-trio-cell is-tip-target"
            tabindex="0"
            :aria-describedby="activeKpiTipKey === 'gap' ? 'sgc-kpi-tip' : undefined"
            @mouseenter="showKpiTip('gap', $event)"
            @mouseleave="hideKpiTip"
            @focus="showKpiTip('gap', $event)"
            @blur="hideKpiTip"
          >
            <strong :class="{ 'is-warn': (props.detail.gapVehicles ?? 0) > 0, 'is-healthy': props.detail.gapVehicles === 0 }">
              {{ fmtNum(props.detail.gapVehicles, 1) }}
            </strong>
            <span class="sgc-trio-label" :class="{ 'is-warn': (props.detail.gapVehicles ?? 0) > 0 }">
              <svg class="sgc-trio-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M8 2.4 14 13H2L8 2.4Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                <path d="M8 6.3v3.1M8 11.2v.1" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
              </svg>
              <span>{{ props.detail.gapVehicles == null ? '缺口待核' : (ranking?.gapRank != null ? `缺口 #${ranking.gapRank}` : '无缺口') }}</span>
            </span>
          </div>

          <div
            class="sgc-trio-cell is-tip-target"
            tabindex="0"
            :aria-describedby="activeKpiTipKey === 'self' ? 'sgc-kpi-tip' : undefined"
            @mouseenter="showKpiTip('self', $event)"
            @mouseleave="hideKpiTip"
            @focus="showKpiTip('self', $event)"
            @blur="hideKpiTip"
          >
            <strong :class="selfSufficiencyCell.tone">{{ selfSufficiencyCell.value }}</strong>
            <span class="sgc-trio-label is-self">
              <svg class="sgc-trio-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M9.1 2.2 4.2 9h3.5l-.8 4.8L11.8 7H8.3l.8-4.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
              </svg>
              <span>{{ selfSufficiencyCell.label }}</span>
            </span>
          </div>
        </section>

        <!-- 4. 快慢充双通道供需账本（保障率 + 需/承/缺） -->
        <div
          v-if="props.detail.satDcPct != null || props.detail.satAcPct != null"
          class="sgc-channel-strip"
          aria-label="快慢充双通道供需账本"
        >
          <div class="sgc-channel-cell" :class="channelTierClass(props.detail.satDcPct)">
            <div class="sgc-channel-head">
              <span class="sgc-channel-label">
                <svg class="sgc-ch-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M9.1 2.2 4.2 9h3.5l-.8 4.8L11.8 7H8.3l.8-4.8Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                </svg>
                <span>快充 DC</span>
              </span>
              <strong>{{ fmtNum(props.detail.satDcPct, 1, '%') }}</strong>
            </div>
            <span class="sgc-channel-ledger" :title="dcLedgerText">{{ dcLedgerText }}</span>
          </div>

          <div class="sgc-channel-cell" :class="channelTierClass(props.detail.satAcPct)">
            <div class="sgc-channel-head">
              <span class="sgc-channel-label">
                <svg class="sgc-ch-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.4a3.5 3.5 0 0 1-7 0V5.5ZM8 11.4v2.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
                <span>慢充 AC</span>
              </span>
              <strong>{{ fmtNum(props.detail.satAcPct, 1, '%') }}</strong>
            </div>
            <span class="sgc-channel-ledger" :title="acLedgerText">{{ acLedgerText }}</span>
          </div>
        </div>

        <!-- 5. 简洁分隔行（格内规模 · 格内运行 · 核心可达圈 · 全时段稳健） -->
        <div class="sgc-divider-list">
          <div class="sgc-divider-row">
            <span class="sgc-row-label">格内站点规模</span>
            <span class="sgc-row-val" :title="inCellScaleSummary">{{ inCellScaleSummary }}</span>
          </div>
          <div class="sgc-divider-row">
            <span class="sgc-row-label">格内运行状态</span>
            <span class="sgc-row-val" :class="{ 'is-warn': inCellRuntimeRow.isWarn }">{{ inCellRuntimeRow.text }}</span>
          </div>
          <div class="sgc-divider-row">
            <span class="sgc-row-label">核心可达圈</span>
            <span class="sgc-row-val" :class="{ 'is-critical': coreReachRow.isBlind }">{{ coreReachRow.text }}</span>
          </div>
          <div
            v-if="props.allPeriodLocked && (props.detail.worstSatisfactionPct != null || props.detail.gapScenarioCount != null)"
            class="sgc-divider-row"
          >
            <span class="sgc-row-label">全时段稳健</span>
            <span class="sgc-row-val">
              <template v-if="props.detail.worstSatisfactionPct != null">最差 {{ fmtNum(props.detail.worstSatisfactionPct, 1, '%') }}</template>
              <template v-if="props.detail.worstSatisfactionPct != null && props.detail.gapScenarioCount != null"> · </template>
              <template v-if="props.detail.gapScenarioCount != null">缺口 {{ props.detail.gapScenarioCount }}/8 情景</template>
            </span>
          </div>
        </div>
      </template>
    </div>

    <footer class="sgc-actions">
      <button type="button" class="sgc-act-btn" @click="emit('jump-to-demand', props.detail)">
        去需求分析看此格
      </button>
      <button type="button" class="sgc-act-btn is-primary" @click="emit('jump-to-siting', props.detail)">
        去新增选址评估此格
      </button>
    </footer>

    <Teleport to="body">
      <div
        v-if="activeKpiTipKey"
        id="sgc-kpi-tip"
        class="sgc-floating-tip"
        :class="{ 'is-dark': props.darkTheme }"
        :style="kpiTipStyle"
        role="tooltip"
      >
        {{ KPI_TIPS[activeKpiTipKey] }}
      </div>
    </Teleport>
  </aside>
</template>

<style scoped>
.sgc-drawer {
  position: fixed;
  top: 72px;
  right: 16px;
  width: 336px;
  max-height: calc(100vh - 156px);
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--panel-plain-bg, rgba(255, 255, 255, 0.92));
  backdrop-filter: blur(18px);
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.12);
  color: var(--text-primary, #0f172a);
  z-index: 36;
  overflow: hidden;
}
.sgc-drawer.is-dark {
  background: rgba(15, 23, 42, 0.9);
  border-color: rgba(148, 163, 184, 0.18);
  color: #f1f5f9;
}
.sgc-scroll {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  min-height: 0;
  padding-right: 2px;
  scrollbar-width: thin;
}
.sgc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}
.sgc-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.sgc-hex-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 7px;
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
  font-weight: 700;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.sgc-hex-chip svg {
  width: 13px;
  height: 13px;
}
.sgc-drawer.is-dark .sgc-hex-chip {
  background: rgba(96, 165, 250, 0.18);
  color: #93c5fd;
}
.sgc-g-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid transparent;
}
.sgc-lock-chip {
  font-size: 10.5px;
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

/* 1. 对齐 DemandGridDrawer 供需缺口的双数字对比卡 */
.sgc-compare-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.sgc-compare-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-card, rgba(255, 255, 255, 0.56));
  font-variant-numeric: tabular-nums;
  transition: border-color 140ms ease, background-color 140ms ease;
  --sgc-accent: #0ea5e9;
}
.sgc-compare-card.is-healthy { --sgc-accent: #059669; }
.sgc-compare-card.is-fair { --sgc-accent: #0284c7; }
.sgc-compare-card.is-weak { --sgc-accent: #d97706; }
.sgc-compare-card.is-critical { --sgc-accent: #dc2626; }
.sgc-drawer.is-dark .sgc-compare-card {
  border-color: rgba(148, 163, 184, 0.16);
  background: rgba(30, 41, 59, 0.68);
}
.sgc-drawer.is-dark .sgc-compare-card.is-healthy { --sgc-accent: #34d399; }
.sgc-drawer.is-dark .sgc-compare-card.is-fair { --sgc-accent: #38bdf8; }
.sgc-drawer.is-dark .sgc-compare-card.is-weak { --sgc-accent: #fbbf24; }
.sgc-drawer.is-dark .sgc-compare-card.is-critical { --sgc-accent: #f87171; }
.sgc-compare-card.is-hoverable {
  cursor: help;
}
.sgc-compare-card.is-hoverable:hover,
.sgc-compare-card.is-hoverable:focus-visible {
  border-color: rgba(37, 99, 235, 0.45);
  outline: none;
}
.sgc-card-label {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
}
.sgc-rank-mini,
.sgc-cap-mini {
  font-size: 10px;
  font-weight: 600;
  color: #2563eb;
  white-space: nowrap;
}
.sgc-drawer.is-dark .sgc-rank-mini,
.sgc-drawer.is-dark .sgc-cap-mini {
  color: #93c5fd;
}
.sgc-card-num {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.15;
  color: var(--text-primary, #0f172a);
}
.sgc-card-num.is-sat {
  color: var(--sgc-accent);
}
.sgc-card-num.is-supply {
  color: var(--accent, #2563eb);
}
.sgc-drawer.is-dark .sgc-card-num.is-supply {
  color: #60a5fa;
}
.sgc-card-num.is-missing {
  font-size: 16px;
  color: #d97706;
}
.sgc-card-num small {
  margin-left: 2px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #64748b);
}
.sgc-card-sub {
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 2. 紧凑 Bullet Graph 基准条 */
.sgc-bullet-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 2px 2px 0;
  --sgc-accent: #0ea5e9;
}
.sgc-bullet-row.is-healthy { --sgc-accent: #10b981; }
.sgc-bullet-row.is-fair { --sgc-accent: #0ea5e9; }
.sgc-bullet-row.is-weak { --sgc-accent: #d97706; }
.sgc-bullet-row.is-critical { --sgc-accent: #dc2626; }
.sgc-bullet-track {
  position: relative;
  height: 7px;
  border-radius: 999px;
  display: flex;
  background: rgba(148, 163, 184, 0.16);
}
.sgc-band {
  height: 100%;
  opacity: 0.2;
}
.sgc-band.is-b1 { width: 30%; background: #ef4444; border-radius: 999px 0 0 999px; }
.sgc-band.is-b2 { width: 30%; background: #f59e0b; }
.sgc-band.is-b3 { width: 25%; background: #38bdf8; }
.sgc-band.is-b4 { width: 15%; background: #10b981; border-radius: 0 999px 999px 0; }
.sgc-bullet-fill {
  position: absolute;
  left: 0;
  top: 1px;
  height: 5px;
  border-radius: 999px;
  background: var(--sgc-accent);
  transition: width 0.2s ease;
}
.sgc-bullet-median {
  position: absolute;
  top: -2px;
  width: 2px;
  height: 11px;
  background: #0f172a;
  transform: translateX(-1px);
  border-radius: 1px;
}
.sgc-drawer.is-dark .sgc-bullet-median {
  background: #f8fafc;
}
.sgc-bullet-target {
  position: absolute;
  left: 85%;
  top: -1px;
  width: 1.5px;
  height: 9px;
  background: rgba(16, 185, 129, 0.85);
}
.sgc-bullet-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
  font-variant-numeric: tabular-nums;
}

/* 3. 对齐 DemandGridDrawer 供需缺口的三格摘要条 */
.sgc-summary-trio {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  font-variant-numeric: tabular-nums;
}
.sgc-trio-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 7px 4px;
  border-radius: 8px;
  background: var(--felt-card, rgba(255, 255, 255, 0.5));
  border: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
}
.sgc-drawer.is-dark .sgc-trio-cell {
  background: rgba(30, 41, 59, 0.58);
  border-color: rgba(148, 163, 184, 0.14);
}
.sgc-trio-cell.is-tip-target { cursor: help; }
.sgc-trio-cell.is-tip-target:hover { background: rgba(148, 163, 184, 0.14); }
.sgc-trio-cell strong {
  font-size: 13.5px;
  font-weight: 700;
  color: inherit;
}
.sgc-trio-cell strong.is-healthy { color: #059669; }
.sgc-trio-cell strong.is-fair { color: #0284c7; }
.sgc-trio-cell strong.is-warn { color: #c2410c; }
.sgc-trio-cell strong.is-critical { color: #dc2626; }
.sgc-trio-cell strong.is-muted { color: var(--text-muted, #64748b); }
.sgc-drawer.is-dark .sgc-trio-cell strong.is-healthy { color: #34d399; }
.sgc-drawer.is-dark .sgc-trio-cell strong.is-fair { color: #38bdf8; }
.sgc-drawer.is-dark .sgc-trio-cell strong.is-warn { color: #fb923c; }
.sgc-drawer.is-dark .sgc-trio-cell strong.is-critical { color: #f87171; }
.sgc-trio-label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
}
.sgc-trio-ico {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  opacity: 0.85;
}
.sgc-trio-label.is-demand .sgc-trio-ico { color: #475569; }
.sgc-trio-label.is-warn .sgc-trio-ico { color: #c2410c; }
.sgc-trio-label.is-self .sgc-trio-ico { color: #2563eb; }
.sgc-drawer.is-dark .sgc-trio-label.is-demand .sgc-trio-ico { color: #cbd5e1; }
.sgc-drawer.is-dark .sgc-trio-label.is-warn .sgc-trio-ico { color: #fb923c; }
.sgc-drawer.is-dark .sgc-trio-label.is-self .sgc-trio-ico { color: #60a5fa; }

/* 4. 快慢充双通道供需账本 */
.sgc-channel-strip {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}
.sgc-channel-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 7px 9px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(148, 163, 184, 0.08);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.sgc-drawer.is-dark .sgc-channel-cell {
  border-color: rgba(148, 163, 184, 0.16);
}
.sgc-channel-cell.is-healthy {
  border-color: rgba(16, 185, 129, 0.42);
  background: rgba(16, 185, 129, 0.09);
}
.sgc-channel-cell.is-healthy strong,
.sgc-channel-cell.is-healthy .sgc-ch-ico { color: #047857; }
.sgc-drawer.is-dark .sgc-channel-cell.is-healthy strong,
.sgc-drawer.is-dark .sgc-channel-cell.is-healthy .sgc-ch-ico { color: #34d399; }
.sgc-channel-cell.is-fair {
  border-color: rgba(14, 165, 233, 0.42);
  background: rgba(14, 165, 233, 0.09);
}
.sgc-channel-cell.is-fair strong,
.sgc-channel-cell.is-fair .sgc-ch-ico { color: #0369a1; }
.sgc-drawer.is-dark .sgc-channel-cell.is-fair strong,
.sgc-drawer.is-dark .sgc-channel-cell.is-fair .sgc-ch-ico { color: #38bdf8; }
.sgc-channel-cell.is-weak {
  border-color: rgba(245, 158, 11, 0.55);
  background: rgba(245, 158, 11, 0.11);
}
.sgc-channel-cell.is-weak strong,
.sgc-channel-cell.is-weak .sgc-ch-ico { color: #b45309; }
.sgc-drawer.is-dark .sgc-channel-cell.is-weak strong,
.sgc-drawer.is-dark .sgc-channel-cell.is-weak .sgc-ch-ico { color: #fbbf24; }
.sgc-channel-cell.is-critical {
  border-color: rgba(239, 68, 68, 0.45);
  background: rgba(239, 68, 68, 0.09);
}
.sgc-channel-cell.is-critical strong,
.sgc-channel-cell.is-critical .sgc-ch-ico { color: #dc2626; }
.sgc-drawer.is-dark .sgc-channel-cell.is-critical strong,
.sgc-drawer.is-dark .sgc-channel-cell.is-critical .sgc-ch-ico { color: #f87171; }
.sgc-channel-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px;
}
.sgc-channel-label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-weight: 600;
  opacity: 0.88;
}
.sgc-ch-ico {
  width: 11.5px;
  height: 11.5px;
  flex-shrink: 0;
}
.sgc-channel-head strong {
  font-size: 12.5px;
  font-weight: 700;
}
.sgc-channel-ledger {
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 5. 简洁分隔行（对齐 DemandGridDrawer divider-static-row） */
.sgc-divider-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
}
.sgc-drawer.is-dark .sgc-divider-list {
  border-top-color: rgba(148, 163, 184, 0.16);
}
.sgc-divider-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 2px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.08);
  font-size: 11.5px;
}
.sgc-drawer.is-dark .sgc-divider-row {
  border-bottom-color: rgba(148, 163, 184, 0.14);
}
.sgc-row-label {
  color: var(--text-muted, #64748b);
  flex-shrink: 0;
}
.sgc-row-val {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sgc-row-val.is-warn { color: #c2410c; }
.sgc-row-val.is-critical { color: #dc2626; }
.sgc-drawer.is-dark .sgc-row-val.is-warn { color: #fb923c; }
.sgc-drawer.is-dark .sgc-row-val.is-critical { color: #f87171; }

.sgc-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  flex-shrink: 0;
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
.sgc-floating-tip {
  position: fixed;
  z-index: 95;
  width: 248px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: rgba(255, 255, 255, 0.985);
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.16);
  color: #0f172a;
  font-size: 11.5px;
  line-height: 1.5;
  pointer-events: none;
}
.sgc-floating-tip.is-dark {
  background: rgba(24, 24, 28, 0.985);
  border-color: rgba(255, 255, 255, 0.14);
  color: #f1f5f9;
}
</style>
