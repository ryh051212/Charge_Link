<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { sendAiChat } from '../api/aiApi.js'
import { coverageLabel } from '../../sites/models/planCoverage.js'
import { createPlan } from '../../sites/api/plansApi.js'

const props = defineProps({
  open: {
    type: Boolean,
    default: false,
  },
  darkTheme: {
    type: Boolean,
    default: false,
  },
  activeTab: { type: String, default: 'sites' },
  regionEpoch: { type: Number, default: 0 },
  activeRegionId: {
    type: String,
    default: 'weidu',
  },
  activeRegionMeta: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits(['close', 'execute-actions'])

const activeRegionName = computed(() => props.activeRegionMeta?.name || (props.activeRegionId === 'weidu' ? '魏都区' : props.activeRegionId))

const quickPrompts = computed(() => {
  const optimize = '预算250万内优化选址并看最优Gap'
  const blindSpots = '工作日上午有哪些10分钟高需求盲区'
  const compare = '对比已注册研究区的覆盖与补盲效益'
  if (props.activeRegionId === 'zhengzhou_longzihu') {
    return [optimize, blindSpots, compare, '查大学城附近充电站']
  }
  if (props.activeRegionId && props.activeRegionId !== 'weidu') {
    return [`查看${activeRegionName.value}高需求10分钟盲区`, optimize, compare]
  }
  return [optimize, blindSpots, compare, '帮我出个工作日上午2站选址方案并看覆盖提升']
})

const inputText = ref('')
const sending = ref(false)
const savingPlanKey = ref('')
const listRef = ref(null)
const inputRef = ref(null)
let msgSeq = 0
function nextMsgId(prefix) {
  msgSeq += 1
  return `${prefix}-${Date.now()}-${msgSeq}`
}
const welcome = {
  id: 'welcome',
  role: 'assistant',
  content: '你好，我是 ChargeLink 空间副驾驶「小可儿」。我可以帮你找出高需求热点和 10 分钟覆盖盲区，按预算、配变容量和排队限制优化选址，并比较推荐方案与精确最优解的差距（Gap）。也可以对比多个研究区的覆盖与补盲效益、保存选址方案或查站定位。',
  actions: [],
}
const messages = ref([welcome])

function formatReplyText(text) {
  return String(text || '').replace(/\*\*(.+?)\*\*/g, '$1')
}

function formatCoveragePct(rate) {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '--'
  return `${(rate * 100).toFixed(1)}%`
}

function formatDistance(meters) {
  if (typeof meters !== 'number' || !Number.isFinite(meters)) return '—'
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`
  return `${Math.round(meters)} m`
}

function executeCardAction(action) {
  if (props.open) emit('execute-actions', [action], props.activeRegionId, props.regionEpoch)
}

function flyToPoint(name, lng, lat, zoom = 16) {
  if (typeof lng !== 'number' || typeof lat !== 'number') return
  executeCardAction({
    type: 'fly_to',
    name,
    lng,
    lat,
    zoom,
  })
}

async function saveGeneratedPlan(act, msgId, actIdx) {
  const key = `${msgId}-${actIdx}`
  if (!act || savingPlanKey.value === key || act._savedPlanId) return
  savingPlanKey.value = key
  act._saveError = ''
  try {
    const scenarioLabel = act.scenario_label || act.scenario || '当前情景'
    const ids = (act.sites || []).map(site => site.id).filter(Boolean)
    const formattedSites = (act.sites || []).map(site => ({
      id: site.id,
      code: site.code,
      name: site.name,
      coordinates: [site.lng, site.lat],
    }))
    const created = await createPlan({
      region: act.region || props.activeRegionId || 'weidu',
      name: `AI · ${scenarioLabel} ${ids.length}站方案`,
      scenario: act.scenario || 'weekday_morning',
      threshold_minutes: act.threshold_minutes || 10,
      max_stations: act.max_stations || ids.length || 3,
      selected_candidate_ids: ids,
      coverage_rate: typeof act.final_coverage_rate === 'number' ? act.final_coverage_rate : null,
      note: '由 AI 地图助手生成并保存',
      snapshot: {
        source: 'ai_assistant',
        coverage: act.coverage,
        constraints: act.constraints,
        stationConfig: act.station_tier ? { tier: act.station_tier } : undefined,
        scenario: act.scenario || 'weekday_morning',
        candidates: formattedSites,
        presetSites: formattedSites,
        metrics: {
          baselineCoveragePct: typeof act.baseline_coverage_rate === 'number' ? Number((act.baseline_coverage_rate * 100).toFixed(1)) : null,
          afterCoveragePct: typeof act.final_coverage_rate === 'number' ? Number((act.final_coverage_rate * 100).toFixed(1)) : null,
          totalCapexWan: act.resource_usage?.total_capex_wan ?? null,
          totalTransformerKva: act.resource_usage?.total_transformer_kva ?? null,
          isGreedyOptimal: act.comparison?.is_greedy_optimal ?? null,
          optimalityGapRatePct: act.comparison?.optimality_gap_rate_pct ?? null,
        },
      },
    })
    act._savedPlanId = created?.id ?? '已保存'
  } catch (err) {
    act._saveError = err?.message || '保存方案失败'
  } finally {
    if (savingPlanKey.value === key) {
      savingPlanKey.value = ''
    }
  }
}

let activeController = null

function handlePanelKeydown(event) {
  if (!props.open || event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', handlePanelKeydown, true)
})

function cancelPrompt() {
  if (activeController && messages.value.at(-1)?.role === 'user') messages.value.pop()
  activeController?.abort()
  activeController = null
  sending.value = false
}

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handlePanelKeydown, true)
  cancelPrompt()
})

watch([() => props.activeRegionId, () => props.regionEpoch], () => {
  cancelPrompt()
  messages.value = [welcome]
  inputText.value = ''
}, { flush: 'sync' })

watch(() => props.open, async (isOpen) => {
  if (!isOpen) {
    cancelPrompt()
    return
  }
  await scrollToBottom()
  if (props.open) inputRef.value?.focus?.()
}, { immediate: true, flush: 'sync' })

async function scrollToBottom() {
  await nextTick()
  if (listRef.value) {
    listRef.value.scrollTop = listRef.value.scrollHeight
  }
}

async function submitPrompt(presetText) {
  const text = String(presetText ?? inputText.value).trim()
  if (!text || sending.value || !props.open) return

  // 立即同步加锁，避免 await scrollToBottom 期间重复点击/回车绕过并发守卫
  const region = props.activeRegionId
  const epoch = props.regionEpoch
  const controller = new AbortController()
  activeController = controller
  const isCurrent = () => activeController === controller && !controller.signal.aborted
    && props.open && props.activeRegionId === region && props.regionEpoch === epoch
  sending.value = true
  inputText.value = ''
  const history = messages.value
    .filter(item => item.id !== 'welcome' && !item.isError)
    .slice(-8)
    .map(item => ({ role: item.role, content: String(item.content || '').slice(0, 1900) }))

  messages.value.push({
    id: nextMsgId('user'),
    role: 'user',
    content: text,
    actions: [],
  })
  void scrollToBottom()
  try {
    const result = await sendAiChat({
      message: text,
      history,
      region,
      contextTab: props.activeTab,
      signal: controller.signal,
    })
    if (!isCurrent()) return
    messages.value.push({
      id: nextMsgId('assistant'),
      role: 'assistant',
      content: result.reply || '已完成处理。',
      actions: result.actions,
    })
    if (result.actions.length) {
      emit('execute-actions', result.actions, region, epoch)
    }
  } catch (err) {
    if (err?.name === 'AbortError' || !isCurrent()) return
    if (!inputText.value) {
      inputText.value = text
    }
    messages.value.push({
      id: nextMsgId('error'),
      role: 'assistant',
      content: err?.message || 'AI 服务暂时不可用，请稍后重试。',
      actions: [],
      isError: true,
    })
  } finally {
    if (activeController === controller) {
      activeController = null
      sending.value = false
      await scrollToBottom()
    }
  }
}
</script>

<template>
  <aside
    v-if="props.open"
    class="ai-assistant-panel"
    :class="{ 'is-dark': props.darkTheme }"
    aria-label="ChargeLink AI 助手"
  >
    <header class="ai-panel-head">
      <div class="ai-head-title">
        <span class="ai-dot" aria-hidden="true"></span>
        <span>AI 地图助手 · {{ activeRegionName }}</span>
      </div>
      <button
        type="button"
        class="ai-close-btn"
        aria-label="关闭 AI 助手"
        @click="emit('close')"
      >
        ×
      </button>
    </header>

    <div ref="listRef" class="ai-msg-list">
      <div
        v-for="msg in messages"
        :key="msg.id"
        class="ai-msg-item"
        :class="[`is-${msg.role}`, { 'is-error': msg.isError }]"
      >
        <div class="ai-msg-bubble">
          <p class="ai-msg-text">{{ formatReplyText(msg.content) }}</p>
          <div v-if="msg.actions?.length" class="ai-action-tags">
            <template v-for="(act, idx) in msg.actions" :key="idx">
              <button
                v-if="act.type === 'fly_to'"
                type="button"
                class="ai-action-chip"
                @click="executeCardAction(act)"
              >
                ✈ 飞往 {{ act.name }}
              </button>

              <div v-else-if="act.type === 'nearby_stations'" class="ai-plan-card">
                <div class="ai-plan-head">
                  <strong>{{ act.center?.name || '周边' }} · 附近充电站</strong>
                  <span class="ai-plan-meta-pill">
                    {{ act.source === 'postgis' ? 'PostGIS' : '本地库' }} · {{ Math.round(act.radius_m || 1000) }}m
                  </span>
                </div>
                <div v-if="act.stations?.length" class="ai-plan-sites">
                  <button
                    v-for="st in act.stations"
                    :key="st.station_id"
                    type="button"
                    class="ai-plan-site-btn"
                    @click="flyToPoint(st.name, st.lng, st.lat, 16)"
                  >
                    <span class="ai-site-main">
                      <span class="ai-site-code">{{ formatDistance(st.distance_m) }}</span>
                      <span class="ai-site-name">{{ st.name }}</span>
                    </span>
                    <span class="ai-site-meta">
                      {{ st.gun_count != null ? `${st.gun_count}枪` : '' }}{{ st.max_gun_power_kw != null ? ` ${Math.round(st.max_gun_power_kw)}kW` : '' }} ✈
                    </span>
                  </button>
                </div>
                <div v-else class="ai-plan-empty">
                  该范围内暂无匹配的充电站记录。
                </div>
              </div>

              <div v-else-if="act.type === 'demand_grids'" class="ai-plan-card">
                <div class="ai-plan-head">
                  <strong>{{ act.scenario_label }} · 网格需求</strong>
                  <span class="ai-plan-meta-pill">
                    均值 {{ act.district_mean_index ?? '—' }}
                  </span>
                </div>
                <div v-if="act.grids?.length" class="ai-plan-sites">
                  <button
                    v-for="g in act.grids"
                    :key="g.grid_id"
                    type="button"
                    class="ai-plan-site-btn"
                    @click="flyToPoint(`网格 ${g.grid_id}`, g.lng, g.lat, 15)"
                  >
                    <span class="ai-site-main">
                      <span class="ai-site-code">{{ g.grid_id }}</span>
                      <span class="ai-site-name">{{ g.dominant_zone }} · {{ g.baseline_covered ? '已覆盖' : '盲区' }}</span>
                    </span>
                    <span class="ai-site-meta">
                      指数 {{ g.demand_index }} ✈
                    </span>
                  </button>
                </div>
              </div>

              <div v-else-if="act.type === 'siting_plan'" class="ai-plan-card">
                <div class="ai-plan-head">
                  <strong>{{ act.scenario_label }} · 选址方案 · {{ coverageLabel(act.demand_basis) }}</strong>
                  <span class="ai-plan-rate">
                    {{ formatCoveragePct(act.baseline_coverage_rate) }} → {{ formatCoveragePct(act.final_coverage_rate) }}
                  </span>
                </div>
                <div v-if="act.sites?.length" class="ai-plan-sites">
                  <button
                    v-for="site in act.sites"
                    :key="site.id"
                    type="button"
                    class="ai-plan-site-btn"
                    @click="flyToPoint(site.name, site.lng, site.lat, 16)"
                  >
                    <span class="ai-site-main">
                      <span class="ai-site-code">{{ site.code }}</span>
                      <span class="ai-site-name">{{ site.name }}</span>
                    </span>
                    <span class="ai-site-meta">
                      {{ site.grid_id ? `${site.grid_id} · ` : '' }}+{{ site.newly_covered_count }}格 ✈
                    </span>
                  </button>
                </div>
                <div v-else class="ai-plan-empty">
                  当前情景已有站点覆盖充分，暂无正增益新增候选点。
                </div>
                <div v-if="act.sites?.length" class="ai-plan-footer">
                  <button
                    type="button"
                    class="ai-save-plan-btn"
                    :disabled="savingPlanKey === `${msg.id}-${idx}` || Boolean(act._savedPlanId)"
                    @click="saveGeneratedPlan(act, msg.id, idx)"
                  >
                    {{ act._savedPlanId ? `已存入方案库 #${act._savedPlanId}` : (savingPlanKey === `${msg.id}-${idx}` ? '保存中…' : '存入方案库') }}
                  </button>
                  <button
                    v-if="act._savedPlanId"
                    type="button"
                    class="ai-open-plans-btn"
                    @click="executeCardAction({ type: 'open_plans' })"
                  >
                    打开方案库
                  </button>
                  <span v-if="act._saveError" class="ai-save-error">{{ act._saveError }}</span>
                </div>
              </div>

              <div v-else-if="act.type === 'siting_optimize'" class="ai-plan-card">
                <div class="ai-plan-head">
                  <strong>{{ act.scenario_label }} · 约束优化 · {{ coverageLabel(act.demand_basis) }}</strong>
                  <span class="ai-plan-rate">
                    {{ formatCoveragePct(act.baseline_coverage_rate) }} → {{ formatCoveragePct(act.final_coverage_rate) }}
                  </span>
                </div>
                <div class="ai-opt-meta">
                  <span v-if="act.comparison?.is_greedy_optimal" class="ai-gap-pill is-ok">✓ 达全局最优</span>
                  <span v-else-if="act.comparison" class="ai-gap-pill is-gap">
                    精确最优 Gap {{ act.comparison.optimality_gap_rate_pct }}%
                  </span>
                  <span v-if="act.resource_usage" class="ai-plan-meta-pill">
                    约 {{ act.resource_usage.total_capex_wan ?? '—' }} 万 · {{ act.resource_usage.total_transformer_kva != null ? `${Math.round(act.resource_usage.total_transformer_kva)} kVA` : '—' }}
                  </span>
                  <span v-if="act.rejected_count > 0" class="ai-plan-meta-pill">
                    约束筛 {{ act.rejected_count }} 处
                  </span>
                </div>
                <div v-if="act.sites?.length" class="ai-plan-sites">
                  <button
                    v-for="site in act.sites"
                    :key="site.id"
                    type="button"
                    class="ai-plan-site-btn"
                    @click="flyToPoint(site.name, site.lng, site.lat, 16)"
                  >
                    <span class="ai-site-main">
                      <span class="ai-site-code">{{ site.code }}</span>
                      <span class="ai-site-name">{{ site.name }}</span>
                    </span>
                    <span class="ai-site-meta">+{{ site.newly_covered_count }}格 ✈</span>
                  </button>
                </div>
                <div v-else class="ai-plan-empty">
                  当前硬约束下无可落地的正增益候选站点，可尝试放宽预算或配变上限。
                </div>
                <div v-if="act.sites?.length" class="ai-plan-footer">
                  <button
                    type="button"
                    class="ai-save-plan-btn"
                    :disabled="savingPlanKey === `${msg.id}-${idx}` || Boolean(act._savedPlanId)"
                    @click="saveGeneratedPlan(act, msg.id, idx)"
                  >
                    {{ act._savedPlanId ? `已存入方案库 #${act._savedPlanId}` : (savingPlanKey === `${msg.id}-${idx}` ? '保存中…' : '存入方案库') }}
                  </button>
                  <button
                    v-if="act._savedPlanId"
                    type="button"
                    class="ai-open-plans-btn"
                    @click="executeCardAction({ type: 'open_plans' })"
                  >
                    打开方案库
                  </button>
                  <span v-if="act._saveError" class="ai-save-error">{{ act._saveError }}</span>
                </div>
              </div>

              <div v-else-if="act.type === 'region_compare'" class="ai-plan-card">
                <div class="ai-plan-head">
                  <strong>{{ act.scenario_label }} · 跨区对比</strong>
                  <span class="ai-plan-meta-pill">{{ act.regions?.length || 0 }} 个研究区</span>
                </div>
                <div v-if="act.regions?.length" class="ai-plan-sites">
                  <button
                    v-for="reg in act.regions"
                    :key="reg.id"
                    type="button"
                    class="ai-plan-site-btn"
                    @click="executeCardAction({ type: 'switch_region', region_id: reg.id })"
                  >
                    <span class="ai-site-main">
                      <span class="ai-site-code">{{ reg.name }}</span>
                      <span class="ai-site-name">
                        {{ reg.station_count ?? '—' }}站 · 10分覆盖 {{ reg.voronoi_area_coverage_pct != null ? `${reg.voronoi_area_coverage_pct}%` : '—' }}
                      </span>
                    </span>
                    <span class="ai-site-meta">
                      {{ reg.two_station_gain_pct != null ? `2站 +${reg.two_station_gain_pct}pp` : '切换' }} ↗
                    </span>
                  </button>
                </div>
              </div>

              <div v-else-if="act.type === 'station_ops'" class="ai-plan-card">
                <div class="ai-plan-head">
                  <strong>运维故障与封枪巡检</strong>
                  <span class="ai-plan-meta-pill">
                    未结 {{ act.total_open_reports }} · 封枪 {{ act.sealed_bay_count }}
                  </span>
                </div>
                <div v-if="act.stations?.length" class="ai-ops-list">
                  <div v-for="st in act.stations" :key="st.station_id" class="ai-ops-item">
                    <div class="ai-ops-head">
                      <button
                        type="button"
                        class="ai-ops-title-btn"
                        :disabled="typeof st.lng !== 'number' || typeof st.lat !== 'number'"
                        @click="flyToPoint(st.station_name, st.lng, st.lat, 16)"
                      >
                        {{ st.station_name }}
                      </button>
                      <span class="ai-ops-badge">
                        工单 {{ st.open_reports }}{{ st.sealed_bay_count > 0 ? ` · 封${st.sealed_bay_count}枪` : '' }}
                      </span>
                    </div>
                    <div v-if="st.diversion_stations?.length" class="ai-ops-alt-row">
                      <span>邻站承接推荐：</span>
                      <button
                        v-for="alt in st.diversion_stations"
                        :key="alt.station_id"
                        type="button"
                        class="ai-ops-alt-btn"
                        @click="flyToPoint(alt.name, alt.lng, alt.lat, 16)"
                      >
                        {{ alt.name }} ({{ formatDistance(alt.distance_m) }})
                      </button>
                    </div>
                  </div>
                </div>
                <div v-else class="ai-plan-empty">
                  {{ act.message || '当前研究区暂无未解决故障或封枪异常站点。' }}
                </div>
              </div>

              <div v-else-if="act.type === 'plan_saved'" class="ai-plan-card is-saved">
                <div class="ai-plan-head">
                  <strong>已存入方案库 #{{ act.id }}</strong>
                  <span class="ai-plan-rate">{{ formatCoveragePct(act.coverage_rate) }}</span>
                </div>
                <div class="ai-plan-saved-row">
                  <span class="ai-site-name">{{ act.name }}（{{ act.scenario_label }}）</span>
                  <button
                    type="button"
                    class="ai-open-plans-btn"
                    @click="executeCardAction({ type: 'open_plans' })"
                  >
                    查看
                  </button>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>

      <div v-if="sending" class="ai-msg-item is-assistant">
        <div class="ai-msg-bubble is-loading">正在思考并调用工具…</div>
      </div>
    </div>

    <div class="ai-quick-row">
      <button
        v-for="prompt in quickPrompts"
        :key="prompt"
        type="button"
        class="ai-quick-chip"
        :disabled="sending"
        @click="submitPrompt(prompt)"
      >
        {{ prompt }}
      </button>
    </div>

    <form class="ai-input-bar" @submit.prevent="submitPrompt()">
      <input
        ref="inputRef"
        v-model="inputText"
        type="text"
        class="ai-input"
        :placeholder="props.activeRegionId === 'weidu' ? '输入指令，例如：查许昌学院附近充电站' : `输入指令，将在「${activeRegionName}」内查询`"
        :disabled="sending"
        maxlength="500"
      />
      <button
        type="submit"
        class="ai-send-btn"
        :disabled="sending || !inputText.trim()"
      >
        发送
      </button>
    </form>
  </aside>
</template>

<style scoped>
.ai-assistant-panel {
  position: fixed;
  top: 62px;
  right: 16px;
  z-index: 50;
  width: 368px;
  max-height: calc(100vh - 96px);
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  border: 1px solid var(--panel-plain-border, rgba(24, 24, 27, 0.1));
  background: var(--panel-plain-bg, rgba(250, 251, 253, 0.96));
  box-shadow: var(--panel-plain-shadow, 0 18px 44px rgba(15, 23, 42, 0.14));
  color: var(--text-primary, #18181b);
  overflow: hidden;
}

.ai-assistant-panel.is-dark {
  border-color: rgba(255, 255, 255, 0.11);
  background: rgba(22, 22, 25, 0.96);
  box-shadow: 0 20px 48px rgba(0, 0, 0, 0.58);
  color: #f4f4f5;
}

.ai-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.2);
}

.is-dark .ai-panel-head {
  border-bottom-color: rgba(255, 255, 255, 0.08);
}

.ai-head-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 600;
}

.ai-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--accent, #2563eb);
  box-shadow: 0 0 0 3px var(--accent-soft, rgba(37, 99, 235, 0.2));
}

.ai-close-btn {
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.7;
}

.ai-close-btn:hover {
  opacity: 1;
  background: rgba(148, 163, 184, 0.18);
}

.ai-msg-list {
  flex: 1;
  min-height: 200px;
  max-height: 360px;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ai-msg-item {
  display: flex;
}

.ai-msg-item.is-user {
  justify-content: flex-end;
}

.ai-msg-item.is-assistant {
  justify-content: flex-start;
}

.ai-msg-bubble {
  max-width: 88%;
  padding: 9px 12px;
  border-radius: 12px;
  font-size: 12.8px;
  line-height: 1.5;
  background: rgba(241, 245, 249, 0.95);
  color: #0f172a;
}

.is-dark .ai-msg-item.is-assistant .ai-msg-bubble {
  background: #222226;
  color: #e4e4e7;
}

.ai-msg-item.is-user .ai-msg-bubble {
  background: var(--accent, #2563eb);
  color: #ffffff;
}

.is-dark .ai-msg-item.is-user .ai-msg-bubble {
  background: #10e8a0;
  color: #09090b;
  font-weight: 600;
}

.ai-msg-item.is-error .ai-msg-bubble {
  background: rgba(239, 68, 68, 0.12);
  color: #dc2626;
  border: 1px solid rgba(239, 68, 68, 0.28);
}

.is-dark .ai-msg-item.is-assistant.is-error .ai-msg-bubble,
.is-dark .ai-msg-item.is-error .ai-msg-bubble {
  background: rgba(239, 68, 68, 0.16);
  border-color: rgba(248, 113, 113, 0.36);
  color: #fca5a5;
}

.ai-msg-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}

.ai-action-tags {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ai-action-chip {
  border: 1px solid rgba(37, 99, 235, 0.3);
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
  font-size: 11.5px;
  padding: 3px 9px;
  cursor: pointer;
}

.is-dark .ai-action-chip {
  color: #93c5fd;
  border-color: rgba(147, 197, 253, 0.35);
}

.ai-plan-card {
  width: 100%;
  margin-top: 4px;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid rgba(37, 99, 235, 0.22);
  background: rgba(255, 255, 255, 0.82);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.ai-plan-card.is-saved {
  border-color: rgba(16, 185, 129, 0.32);
}

.is-dark .ai-plan-card {
  border-color: rgba(255, 255, 255, 0.1);
  background: #1a1a1e;
}

.ai-plan-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.ai-plan-meta-pill {
  font-size: 11px;
  opacity: 0.78;
  white-space: nowrap;
}

.ai-plan-rate {
  font-size: 11.5px;
  font-weight: 600;
  color: #059669;
  white-space: nowrap;
}

.is-dark .ai-plan-rate {
  color: #34d399;
}

.ai-plan-sites {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ai-plan-site-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.26);
  background: rgba(248, 250, 252, 0.85);
  color: inherit;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}

.ai-plan-site-btn:hover {
  border-color: #2563eb;
}

.is-dark .ai-plan-site-btn {
  border-color: rgba(255, 255, 255, 0.09);
  background: #242429;
}

.is-dark .ai-plan-site-btn:hover {
  border-color: rgba(16, 232, 160, 0.55);
}

.ai-site-main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ai-site-code {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(37, 99, 235, 0.14);
  color: #1d4ed8;
  font-weight: 600;
  font-size: 11px;
}

.is-dark .ai-site-code {
  color: #93c5fd;
}

.ai-site-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-site-meta {
  flex-shrink: 0;
  opacity: 0.75;
  font-size: 11px;
}

.ai-plan-empty {
  font-size: 11.5px;
  opacity: 0.8;
}

.ai-plan-footer,
.ai-plan-saved-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 2px;
}

.ai-save-plan-btn,
.ai-open-plans-btn {
  border: 1px solid rgba(37, 99, 235, 0.28);
  border-radius: 7px;
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
  font-size: 11px;
  padding: 3px 8px;
  cursor: pointer;
  white-space: nowrap;
}

.ai-save-plan-btn:disabled {
  opacity: 0.75;
  cursor: default;
}

.is-dark .ai-save-plan-btn,
.is-dark .ai-open-plans-btn {
  color: #93c5fd;
  border-color: rgba(147, 197, 253, 0.32);
}

.ai-save-error {
  font-size: 11px;
  color: #dc2626;
}

.ai-quick-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 0 14px 10px;
}

.ai-quick-chip {
  border: 1px solid rgba(148, 163, 184, 0.32);
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font-size: 11.5px;
  padding: 3px 9px;
  cursor: pointer;
  opacity: 0.85;
}

.ai-quick-chip:hover:not(:disabled) {
  opacity: 1;
  border-color: #2563eb;
  color: #2563eb;
}

.is-dark .ai-quick-chip {
  border-color: rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.04);
  color: #d4d4d8;
}

.is-dark .ai-quick-chip:hover:not(:disabled) {
  border-color: rgba(16, 232, 160, 0.55);
  color: #10e8a0;
}

.ai-input-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-top: 1px solid rgba(148, 163, 184, 0.22);
}

.is-dark .ai-input-bar {
  border-top-color: rgba(255, 255, 255, 0.08);
}

.ai-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 10px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: #ffffff;
  color: inherit;
  font-size: 12.8px;
  outline: none;
  transition: border-color 150ms var(--ease-out);
}

.is-dark .ai-input {
  border-color: rgba(255, 255, 255, 0.14);
  background: #1f1f23;
  color: #f4f4f5;
}

.ai-input:focus {
  border-color: var(--accent, #2563eb);
}

.ai-send-btn {
  height: 36px;
  padding: 0 14px;
  border: none;
  border-radius: 10px;
  background: var(--accent, #2563eb);
  color: #ffffff;
  font-size: 12.8px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 150ms var(--ease-out), transform 140ms var(--ease-out);
}

.is-dark .ai-send-btn:not(:disabled) {
  background: #10e8a0;
  color: #09090b;
}

.ai-send-btn:disabled {
  background: rgba(148, 163, 184, 0.24);
  color: rgba(100, 116, 139, 0.78);
  cursor: not-allowed;
}

.is-dark .ai-send-btn:disabled {
  background: rgba(255, 255, 255, 0.08);
  color: #71717a;
}

.ai-opt-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: 6px;
}

.ai-gap-pill {
  padding: 2px 6px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
}

.ai-gap-pill.is-ok {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.ai-gap-pill.is-gap {
  background: rgba(37, 99, 235, 0.14);
  color: #1d4ed8;
}

.is-dark .ai-gap-pill.is-ok {
  background: rgba(16, 185, 129, 0.22);
  color: #6ee7b7;
}

.is-dark .ai-gap-pill.is-gap {
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
}

.ai-ops-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ai-ops-item {
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.24);
  background: rgba(248, 250, 252, 0.7);
}

.is-dark .ai-ops-item {
  background: rgba(39, 39, 42, 0.7);
  border-color: rgba(255, 255, 255, 0.1);
}

.ai-ops-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.ai-ops-title-btn {
  border: none;
  background: transparent;
  padding: 0;
  color: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}

.ai-ops-badge {
  font-size: 11px;
  color: #b91c1c;
  white-space: nowrap;
}

.is-dark .ai-ops-badge {
  color: #fca5a5;
}

.ai-ops-alt-row {
  margin-top: 4px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: #475569;
}

.is-dark .ai-ops-alt-row {
  color: #a1a1aa;
}

.ai-ops-alt-btn {
  border: 1px solid rgba(37, 99, 235, 0.28);
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
  border-radius: 6px;
  padding: 1px 6px;
  font-size: 11px;
  cursor: pointer;
}

.is-dark .ai-ops-alt-btn {
  border-color: rgba(96, 165, 250, 0.35);
  background: rgba(59, 130, 246, 0.18);
  color: #93c5fd;
}
</style>
