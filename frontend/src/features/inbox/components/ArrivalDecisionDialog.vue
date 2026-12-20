<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { pushCollabDispatch, ERROR_REPORT_CATEGORY_MAP } from '../../auth/api/errorReportsApi.js'
import { arrivalDecision, decisionNotice, recommend } from '../models/arrivalDecision.js'
import { dispatchTarget } from '../models/dispatchTarget.js'
import { matchStationToRecord } from '../../service/composables/useMobileCollabState.js'

const props = defineProps({
  report: { type: Object, required: true },
  snapshots: { type: Array, required: true },
  options: { type: Object, required: true },
})
const emit = defineEmits(['close', 'sent'])

const dialog = ref(null)
const selectedId = ref('')
const hoveredId = ref('')
const busy = ref(false)
const error = ref('')
const controller = new AbortController()

const RISK_LABELS = { low: '低风险', medium: '余位偏紧', high: '高风险' }
const TRAVEL_SOURCE_LABELS = {
  road_speed_live: '路速与路况系数',
  road_speed_static: '静态路速',
  distance_fallback: '距离折算',
}

const sourceSnapshot = computed(() => (
  props.snapshots.find(s => String(s.station.id) === props.report.station_id)
  || props.snapshots.find(s => matchStationToRecord(s.station, props.report))
  || null
))

const comparison = computed(() => (
  sourceSnapshot.value && arrivalDecision(sourceSnapshot.value, props.snapshots, props.report, props.options)
))
const stay = computed(() => comparison.value?.stay)
const transfer = computed(() => {
  const list = comparison.value?.candidates || []
  return list.find(x => x.id === selectedId.value) || list[0] || null
})
const recommended = computed(() => recommend(stay.value, transfer.value))
const difference = computed(() => (
  !stay.value || stay.value.wait == null || !transfer.value
    ? null
    : Number((stay.value.total - transfer.value.total).toFixed(1))
))
const category = computed(() => ERROR_REPORT_CATEGORY_MAP[props.report.category] || '现场异常')

const transferFormulaTip = computed(() => {
  const t = transfer.value
  if (!t) return ''
  const src = TRAVEL_SOURCE_LABELS[t.travel_source] || ''
  return `现空 ${t.idle} + 释放 ${t.released} − 排队 ${t.queue} − 引导 ${t.guided} − 背景来车 ${t.background}${src ? `（${src}）` : ''}`
})

function formatDistance(meters) {
  if (!Number.isFinite(meters)) return ''
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`
}

function shortStationName(name) {
  const text = String(name || '').trim()
  const compact = text.replace(/汽车充电站|充电站/g, '').trim() || text
  return compact.length > 10 ? `${compact.slice(0, 10)}…` : compact
}

// 周边候选站点交互式示意小地图（按真实经纬度局部平面投影，无外网底图依赖，暗夜自动联动）
const MAP_W = 320
const MAP_H = 152
const MAP_CX = MAP_W / 2
const MAP_CY = MAP_H / 2
const MAP_MAX_R = 54

const miniMap = computed(() => {
  const src = sourceSnapshot.value?.station
  const list = comparison.value?.candidates || []
  if (!src || !Number.isFinite(src.lng) || !Number.isFinite(src.lat) || !list.length) return null

  const byId = new Map(props.snapshots.map(s => [s.station.id, s.station]))
  const cosLat = Math.cos((src.lat * Math.PI) / 180)
  const raw = []
  for (const item of list) {
    const st = byId.get(item.id)
    if (!st || !Number.isFinite(st.lng) || !Number.isFinite(st.lat)) continue
    const dx = (st.lng - src.lng) * 111320 * cosLat
    const dy = -(st.lat - src.lat) * 111320
    raw.push({ ...item, dx, dy })
  }
  if (!raw.length) return null

  // 默认展示最近的 8 个候选站，并确保当前选中站始终可见
  const activeId = transfer.value?.id
  const visible = raw.slice(0, 8)
  if (activeId && !visible.some(p => p.id === activeId)) {
    const active = raw.find(p => p.id === activeId)
    if (active) visible[visible.length - 1] = active
  }

  const maxDist = Math.max(250, ...visible.map(p => Math.hypot(p.dx, p.dy)))
  let ringMeters = 500
  if (maxDist > 400 && maxDist <= 850) ringMeters = 1000
  else if (maxDist > 850 && maxDist <= 1700) ringMeters = 2000
  else if (maxDist > 1700) ringMeters = Math.ceil(maxDist / 1000) * 1000

  const scale = MAP_MAX_R / ringMeters
  const points = visible.map(item => {
    const x = MAP_CX + item.dx * scale
    const y = MAP_CY + item.dy * scale
    const anchor = x > MAP_W - 108 ? 'end' : 'start'
    const labelX = anchor === 'end' ? x - 10 : x + 10
    return {
      id: item.id,
      name: item.name,
      shortName: shortStationName(item.name),
      total: item.total,
      distance: item.distance,
      risk: item.risk,
      x,
      y,
      anchor,
      labelX,
      selected: item.id === activeId,
    }
  })

  const selectedPoint = points.find(p => p.selected) || null
  const midLen = selectedPoint ? Math.hypot(selectedPoint.x - MAP_CX, selectedPoint.y - MAP_CY) : 0
  return {
    ringLabel: formatDistance(ringMeters),
    points,
    selectedPoint,
    showMidLabel: midLen >= 38,
    midX: selectedPoint ? (MAP_CX + selectedPoint.x) / 2 : MAP_CX,
    midY: selectedPoint ? (MAP_CY + selectedPoint.y) / 2 : MAP_CY,
  }
})

const hoveredPoint = computed(() => (
  miniMap.value?.points.find(p => p.id === hoveredId.value && !p.selected) || null
))

function pickCandidate(id) {
  if (busy.value) return
  selectedId.value = id
}

onMounted(() => dialog.value.showModal())
onBeforeUnmount(() => {
  controller.abort()
  dialog.value?.close()
})

async function send() {
  if (busy.value || !stay.value) return
  const r = props.report
  const target = transfer.value
  const station = props.snapshots.find(s => s.station.id === target?.id)?.station
  // 旧版车主卡片只读取排队时间和说明，补充两边的广义耗时，保留 wait 原始语义。
  const notice = [decisionNotice]
  if (stay.value.total != null) notice.push(`本站含风险 ${stay.value.riskMinutes} 分钟，共 ${stay.value.total} 分钟。${stay.value.label}`)
  if (target) notice.push(`邻站含风险 ${target.riskMinutes} 分钟。${target.label}`)
  busy.value = true
  error.value = ''
  try {
    await pushCollabDispatch({
      from_station: r.station_name, to_station: target?.name || r.station_name,
      bay_id: r.bay_id, linked_task_id: r.ticket_code, target_device_id: r.device_id,
      dispatch_kind: 'ARRIVAL_DECISION', spatial_snapshot: dispatchTarget(station),
      voucher_yuan: 0, save_min: Math.min(90, Math.max(0, Math.round(difference.value ?? 0))),
      wait_min: Math.min(120, Math.round(stay.value.wait ?? 0)), reason: category.value,
      decision_payload: { stay: stay.value, transfer: target, recommended: recommended.value, notice: notice.join(' ') },
    }, { signal: controller.signal })
    if (!controller.signal.aborted) emit('sent')
  } catch (err) {
    if (!controller.signal.aborted) error.value = err.message || '发送失败，请重新核对工单'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <dialog ref="dialog" class="ad-dialog" aria-labelledby="arrival-title" @keydown.stop @cancel.prevent="emit('close')">
    <header class="ad-head">
      <div class="ad-head-main">
        <div class="ad-kicker">
          <span class="ad-code">{{ report.ticket_code }}</span>
          <span class="ad-cat">{{ category }}</span>
        </div>
        <h2 id="arrival-title">{{ report.station_name }} · {{ report.bay_id }}</h2>
      </div>
      <button type="button" class="ad-close" aria-label="关闭弹窗" @click="emit('close')">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" aria-hidden="true">
          <path d="M3.2 3.2 10.8 10.8M10.8 3.2 3.2 10.8" />
        </svg>
        <span>关闭</span>
      </button>
    </header>

    <template v-if="stay">
      <div class="ad-verdict" :class="!transfer && stay.wait == null ? 'is-empty' : `is-${recommended}`">
        <span class="ad-verdict-badge">
          <template v-if="!transfer && stay.wait == null">暂无方案</template>
          <template v-else>{{ recommended === 'transfer' ? '建议转站' : '建议留站' }}</template>
        </span>
        <span class="ad-verdict-reason">
          <template v-if="!transfer && stay.wait == null">请联系车主</template>
          <template v-else-if="difference != null">
            {{ Math.abs(difference) <= 3 ? '耗时接近，留站可少挪一次车' : (difference > 0 ? '转站' : '留站') + '快 ' + Math.abs(difference) + ' 分钟' }}
          </template>
        </span>
        <span v-if="options.historyStatus !== 'ready'" class="ad-history-warn">
          {{ options.historyStatus === 'error' ? '历史读取失败 · 按中性先验' : '历史加载中 · 按中性先验' }}
        </span>
      </div>

      <div class="ad-comparison">
        <!-- 留在本站 -->
        <section class="ad-col" :class="{ 'is-rec': recommended === 'stay' && stay.wait != null }">
          <div class="ad-col-hd">
            <h3>留在本站</h3>
            <span v-if="recommended === 'stay' && stay.wait != null" class="ad-rec-tag">推荐</span>
          </div>

          <div class="ad-hero-row">
            <strong class="ad-big-num">{{ stay.wait == null ? '暂无可用' : stay.total }}<em v-if="stay.wait != null">分钟</em></strong>
            <span v-if="stay.wait != null" class="ad-breakdown">等待 {{ stay.wait }} · 风险 {{ stay.riskMinutes }}</span>
          </div>

          <div class="ad-pills">
            <span v-if="stay.freeBay" class="ad-pill is-ok">可换至 {{ stay.freeBay }}</span>
            <span class="ad-pill">{{ stay.slot }} {{ stay.slotScore }} · 秩序 {{ stay.orderScore }}</span>
            <span v-if="stay.label" class="ad-pill" :class="{ 'is-warn': stay.warning }">{{ stay.label }}</span>
            <span v-if="stay.estimated" class="ad-pill is-warn">需等下轮</span>
          </div>

          <div class="ad-counters">
            <div><span>在充</span><b>{{ stay.charging }}</b></div>
            <div><span>待取车</span><b>{{ stay.full }}</b></div>
            <div><span>排队</span><b>{{ stay.queue }}</b></div>
          </div>

          <div v-if="stay.fastest?.length" class="ad-guns">
            <div v-for="g in stay.fastest" :key="g.bayCode" class="ad-gun">
              <span class="ad-gun-code">{{ g.bayCode }}</span>
              <span class="ad-gun-meta">{{ g.soc ?? '—' }}% · {{ g.kw }} kW</span>
              <b class="ad-gun-eta">{{ g.remainingMinutes }} 分</b>
            </div>
          </div>
        </section>

        <!-- 前往邻站 + 周边小地图 -->
        <section v-if="transfer" class="ad-col" :class="{ 'is-rec': recommended === 'transfer' }">
          <div class="ad-col-hd">
            <select
              class="ad-select"
              :value="transfer.id"
              aria-label="选择邻站"
              :disabled="busy"
              @change="selectedId = $event.target.value"
            >
              <option v-for="item in comparison.candidates" :key="item.id" :value="item.id">
                {{ item.name }} · {{ item.total }} 分
              </option>
            </select>
            <span v-if="recommended === 'transfer'" class="ad-rec-tag">推荐</span>
          </div>

          <div v-if="miniMap" class="ad-minimap" aria-label="周边候选站点示意小地图">
            <svg :viewBox="`0 0 ${MAP_W} ${MAP_H}`" class="ad-map-svg">
              <line :x1="MAP_CX" y1="14" :x2="MAP_CX" :y2="MAP_H - 14" class="ad-map-axis" />
              <line x1="20" :y1="MAP_CY" :x2="MAP_W - 20" :y2="MAP_CY" class="ad-map-axis" />
              <circle :cx="MAP_CX" :cy="MAP_CY" :r="MAP_MAX_R * 0.5" class="ad-map-ring" />
              <circle :cx="MAP_CX" :cy="MAP_CY" :r="MAP_MAX_R" class="ad-map-ring" />
              <text :x="MAP_CX" y="13" text-anchor="middle" class="ad-map-north">N</text>

              <line
                v-if="miniMap.selectedPoint"
                :x1="MAP_CX"
                :y1="MAP_CY"
                :x2="miniMap.selectedPoint.x"
                :y2="miniMap.selectedPoint.y"
                class="ad-map-link"
              />
              <g v-if="miniMap.selectedPoint && miniMap.showMidLabel" :transform="`translate(${miniMap.midX}, ${miniMap.midY})`">
                <rect x="-24" y="-9" width="48" height="18" rx="9" class="ad-map-dist-bg" />
                <text y="3.5" text-anchor="middle" class="ad-map-dist-tx">{{ formatDistance(transfer.distance) }}</text>
              </g>

              <!-- 本站 -->
              <g :transform="`translate(${MAP_CX}, ${MAP_CY})`">
                <circle r="9" class="ad-node-origin-halo" />
                <circle r="4.8" class="ad-node-origin" />
                <text y="19" text-anchor="middle" class="ad-node-label is-origin">本站</text>
              </g>

              <!-- 周边候选站 -->
              <g
                v-for="pt in miniMap.points"
                :key="pt.id"
                class="ad-map-node"
                :class="{ 'is-selected': pt.selected, 'is-high': pt.risk === 'high' }"
                role="button"
                tabindex="0"
                :aria-label="`选择 ${pt.name}，约 ${pt.total} 分钟，直线 ${formatDistance(pt.distance)}`"
                @click="pickCandidate(pt.id)"
                @mouseenter="hoveredId = pt.id"
                @mouseleave="hoveredId = ''"
                @keydown.enter.prevent="pickCandidate(pt.id)"
                @keydown.space.prevent="pickCandidate(pt.id)"
              >
                <title>{{ pt.name }} · {{ pt.total }} 分 · {{ formatDistance(pt.distance) }}</title>
                <circle v-if="pt.selected" :cx="pt.x" :cy="pt.y" r="10" class="ad-node-sel-halo" />
                <circle :cx="pt.x" :cy="pt.y" :r="pt.selected ? 5.2 : 4.2" class="ad-node-dot" />
                <text
                  v-if="pt.selected"
                  :x="pt.labelX"
                  :y="pt.y + 4"
                  :text-anchor="pt.anchor"
                  class="ad-node-label is-selected"
                >
                  {{ pt.shortName }}
                </text>
              </g>
            </svg>
            <div class="ad-map-foot">
              <span v-if="hoveredPoint" class="ad-map-hover">{{ hoveredPoint.shortName }} · {{ hoveredPoint.total }} 分</span>
              <span v-else class="ad-map-scale">外圈 {{ miniMap.ringLabel }} · 点选切换</span>
              <span class="ad-map-legend">
                <i><b class="is-o"></b>本站</i>
                <i><b class="is-s"></b>选中</i>
              </span>
            </div>
          </div>

          <div class="ad-hero-row">
            <strong class="ad-big-num">{{ transfer.total }}<em>分钟</em></strong>
            <span class="ad-breakdown">车程 {{ transfer.drive }} · 等待 {{ transfer.wait }} · 风险 {{ transfer.riskMinutes }}</span>
          </div>

          <div class="ad-pills">
            <span
              class="ad-pill"
              :class="transfer.risk === 'high' ? 'is-danger' : transfer.risk === 'medium' ? 'is-warn' : 'is-ok'"
              :title="transferFormulaTip"
            >
              预计余 {{ transfer.net }} 枪 · {{ RISK_LABELS[transfer.risk] }}
            </span>
            <span class="ad-pill">现空 {{ transfer.idle }}</span>
            <span class="ad-pill">{{ formatDistance(transfer.distance) }}</span>
            <span class="ad-pill">{{ transfer.slot }} {{ transfer.slotScore }} · 秩序 {{ transfer.orderScore }}</span>
            <span v-if="transfer.label" class="ad-pill" :class="{ 'is-warn': transfer.warning }">{{ transfer.label }}</span>
          </div>
        </section>

        <section v-else class="ad-col ad-col-empty">
          <span>周边 5 km 内暂无可用替代站</span>
        </section>
      </div>

      <p v-if="error" class="ad-error" role="alert">{{ error }}</p>

      <footer class="ad-foot">
        <span class="ad-note" :title="decisionNotice">模型估算供参考，详情随推送附带</span>
        <button
          type="button"
          class="ad-send"
          :disabled="busy || (!transfer && stay.wait == null)"
          @click="send"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12.2 2 6.3 7.9M12.2 2 8.4 12.2 6.3 7.9 2 5.8 12.2 2Z" />
          </svg>
          <span>{{ busy ? '发送中…' : '推送给该车主' }}</span>
        </button>
      </footer>
    </template>

    <p v-else class="ad-error" role="alert">未匹配到本站枪位，请先核对站点和枪号。</p>
  </dialog>
</template>

<style scoped>
.ad-dialog {
  margin: auto;
  width: min(820px, 92vw);
  max-height: 88vh;
  padding: 20px 22px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-float);
  background: var(--panel-plain-bg, var(--surface-card));
  color: var(--text-primary);
  font: 13px/1.5 var(--font-sans);
  font-variant-numeric: tabular-nums;
  box-shadow: var(--shadow-popover);
  overflow-y: auto;
}

.ad-dialog::backdrop {
  background: rgba(15, 23, 42, 0.45);
  backdrop-filter: blur(4px);
}

.ad-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.ad-head-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ad-kicker {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.ad-code {
  padding: 1px 7px;
  border-radius: var(--radius-tag);
  background: var(--surface-subtle);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-weight: 600;
}

.ad-cat {
  color: var(--text-muted);
  font-weight: 520;
}

.ad-head h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 19px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.25;
  color: var(--text-primary);
}

.ad-close {
  flex: none;
  height: 32px;
  padding: 0 11px;
  border-radius: var(--radius-control);
  border: 1px solid var(--border-hairline);
  background: var(--surface-subtle);
  color: var(--text-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 560;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  transition: border-color 140ms var(--ease-out), color 140ms var(--ease-out), background-color 140ms var(--ease-out);
}

.ad-close:hover {
  border-color: var(--border-strong);
  background: var(--surface-raised);
  color: var(--text-primary);
}

.ad-verdict {
  margin: 14px 0;
  padding: 9px 12px;
  border-radius: 10px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ad-verdict.is-empty {
  background: color-mix(in srgb, var(--status-warn) 10%, var(--surface-subtle));
  border-color: color-mix(in srgb, var(--status-warn) 28%, transparent);
}

.ad-verdict-badge {
  padding: 2px 8px;
  border-radius: var(--radius-tag);
  background: var(--accent);
  color: #ffffff;
  font-size: 12px;
  font-weight: 660;
}

.ad-verdict.is-empty .ad-verdict-badge {
  background: var(--status-warn);
}

.ad-verdict-reason {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.ad-history-warn {
  margin-left: auto;
  font-size: 12px;
  color: var(--status-warn);
  font-weight: 560;
}

.ad-comparison {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.ad-col {
  min-width: 0;
  padding: 15px 16px;
  border-radius: var(--radius-card);
  border: 1px solid var(--border-hairline);
  background: var(--surface-card);
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.ad-col.is-rec {
  border-color: var(--accent-border);
  background: color-mix(in srgb, var(--accent) 4%, var(--surface-card));
}

.ad-col-empty {
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  min-height: 180px;
}

.ad-col-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ad-col-hd h3 {
  margin: 0;
  font-size: 14.5px;
  font-weight: 680;
  color: var(--text-primary);
}

.ad-rec-tag {
  flex: none;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12px;
  font-weight: 660;
}

.ad-select {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 9px;
  border-radius: var(--radius-control);
  border: 1px solid var(--border-strong);
  background: var(--surface-subtle);
  color: var(--text-primary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.ad-select option {
  color: CanvasText;
  background: Canvas;
}

.ad-hero-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 10px;
}

.ad-big-num {
  font-family: var(--font-display);
  font-size: 28px;
  font-weight: 760;
  line-height: 1.05;
  letter-spacing: -0.025em;
  color: var(--text-primary);
}

.ad-big-num em {
  font-style: normal;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-muted);
  margin-left: 3px;
}

.ad-breakdown {
  font-size: 12px;
  color: var(--text-secondary);
}

.ad-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ad-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 8px;
  border-radius: var(--radius-tag);
  background: var(--surface-subtle);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 560;
  line-height: 1.25;
}

.ad-pill.is-ok {
  background: color-mix(in srgb, var(--status-ok) 12%, transparent);
  color: color-mix(in srgb, var(--status-ok) 82%, var(--text-primary));
  font-weight: 620;
}

.ad-pill.is-warn {
  background: color-mix(in srgb, var(--status-warn) 12%, transparent);
  color: color-mix(in srgb, var(--status-warn) 80%, var(--text-primary));
  font-weight: 600;
}

.ad-pill.is-danger {
  background: color-mix(in srgb, var(--status-danger) 12%, transparent);
  color: var(--status-danger);
  font-weight: 620;
}

.ad-counters {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.ad-counters > div {
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--surface-subtle);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ad-counters span {
  font-size: 12px;
  color: var(--text-muted);
}

.ad-counters b {
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}

.ad-guns {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ad-gun {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 7px;
  background: var(--surface-subtle);
  font-size: 12.5px;
}

.ad-gun-code {
  font-family: var(--font-mono);
  font-weight: 640;
  color: var(--text-primary);
}

.ad-gun-meta {
  color: var(--text-secondary);
}

.ad-gun-eta {
  margin-left: auto;
  font-weight: 680;
  color: var(--text-primary);
}

/* 周边站点示意小地图 */
.ad-minimap {
  border-radius: 10px;
  border: 1px solid var(--border-hairline);
  background: var(--surface-subtle);
  overflow: hidden;
}

.ad-map-svg {
  display: block;
  width: 100%;
  height: 148px;
}

.ad-map-axis {
  stroke: var(--border-hairline);
  stroke-width: 1;
}

.ad-map-ring {
  fill: none;
  stroke: var(--border-strong);
  stroke-width: 1;
  stroke-dasharray: 3 3;
  opacity: 0.72;
}

.ad-map-north {
  fill: var(--text-muted);
  font-size: 10px;
  font-weight: 700;
}

.ad-map-link {
  stroke: var(--status-ok);
  stroke-width: 1.8;
  stroke-dasharray: 4 3;
}

.ad-map-dist-bg {
  fill: var(--surface-card);
  stroke: color-mix(in srgb, var(--status-ok) 36%, transparent);
  stroke-width: 1;
}

.ad-map-dist-tx {
  fill: var(--text-primary);
  font-size: 10.5px;
  font-weight: 650;
}

.ad-node-origin-halo {
  fill: color-mix(in srgb, var(--accent) 18%, transparent);
}

.ad-node-origin {
  fill: var(--accent);
  stroke: var(--surface-card);
  stroke-width: 1.8;
}

.ad-map-node {
  cursor: pointer;
}

.ad-node-dot {
  fill: var(--text-muted);
  stroke: var(--surface-card);
  stroke-width: 1.6;
  transition: transform 140ms var(--ease-out), fill 140ms var(--ease-out);
  transform-box: fill-box;
  transform-origin: center;
}

.ad-map-node:hover .ad-node-dot {
  fill: var(--accent);
  transform: scale(1.25);
}

.ad-map-node.is-selected .ad-node-dot {
  fill: var(--status-ok);
}

.ad-map-node.is-high.is-selected .ad-node-dot {
  fill: var(--status-danger);
}

.ad-node-sel-halo {
  fill: color-mix(in srgb, var(--status-ok) 20%, transparent);
}

.ad-map-node.is-high .ad-node-sel-halo {
  fill: color-mix(in srgb, var(--status-danger) 20%, transparent);
}

.ad-node-label {
  font-size: 11px;
  font-weight: 640;
  fill: var(--text-primary);
  pointer-events: none;
}

.ad-node-label.is-origin {
  fill: var(--accent);
}

.ad-map-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  border-top: 1px solid var(--border-hairline);
  background: color-mix(in srgb, var(--surface-card) 72%, var(--surface-subtle));
  font-size: 12px;
  color: var(--text-muted);
}

.ad-map-hover {
  color: var(--text-primary);
  font-weight: 580;
}

.ad-map-legend {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  white-space: nowrap;
}

.ad-map-legend i {
  font-style: normal;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ad-map-legend b {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  display: inline-block;
}

.ad-map-legend b.is-o {
  background: var(--accent);
}

.ad-map-legend b.is-s {
  background: var(--status-ok);
}

.ad-error {
  margin: 12px 0 0;
  padding: 8px 11px;
  border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--status-danger) 10%, transparent);
  color: var(--status-danger);
  font-size: 12.5px;
  font-weight: 580;
}

.ad-foot {
  margin-top: 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.ad-note {
  font-size: 12px;
  color: var(--text-muted);
  cursor: help;
}

.ad-send {
  height: 36px;
  padding: 0 18px;
  border-radius: 9px;
  border: 0;
  background: var(--accent);
  color: #ffffff;
  font: inherit;
  font-size: 13px;
  font-weight: 640;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  box-shadow: 0 4px 12px -2px rgba(37, 99, 235, 0.34);
  transition: background-color 140ms var(--ease-out), transform 110ms var(--ease-out);
}

.ad-send:hover:not(:disabled) {
  background: var(--accent-hover);
  transform: translateY(-0.5px);
}

.ad-send:disabled {
  opacity: 0.52;
  cursor: default;
  box-shadow: none;
}

.ad-close:focus-visible,
.ad-select:focus-visible,
.ad-send:focus-visible,
.ad-map-node:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .ad-close,
  .ad-send,
  .ad-node-dot {
    transition: none;
  }
}
</style>
