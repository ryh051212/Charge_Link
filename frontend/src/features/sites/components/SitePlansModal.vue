<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createPlan, deletePlan, fetchPlans, patchPlan } from '../api/plansApi.js'
import { downloadPlanReport } from '../models/planExport.js'
import { parsePlanImportJson } from '../models/planImport.js'
import {
  downloadMarkdownAssessmentReport,
  openPrintablePdfAssessmentReport,
} from '../models/siteReportBuilder.js'

// Atlas × Felt 风格「选址方案库」弹窗：
// 直接联调 FastAPI + PostgreSQL 的 4 个 CRUD 接口：
// - POST   /api/plans          保存当前地图选址方案，或把导入的 JSON 方案文件入库
// - GET    /api/plans          按研究区、情景筛选、关键词模糊搜索与分页读取方案列表
// - PATCH  /api/plans/{id}     局部更新方案备注（不覆盖其余字段）
// - DELETE /api/plans/{id}     删除方案

const props = defineProps({
  open: {
    type: Boolean,
    default: false,
  },
  planStatus: {
    type: Object,
    required: true,
  },
  // 未产生当前方案时草稿为 null，已存方案仍可查询和打开。
  currentDraft: {
    type: Object,
    default: null,
  },
  // 已注册研究区列表（{ id, name }），用于地区筛选、标签显示与导入归属校验
  regions: {
    type: Array,
    default: () => [],
  },
  // 当前地图所在研究区 ID：保存时写入方案，列表默认只看本区
  activeRegionId: {
    type: String,
    default: '',
  },
})

const emit = defineEmits(['close', 'apply-plan'])

// 8 个标准情景选项（用于列表按情景筛选与可读中文显示）
const SCENARIO_OPTIONS = [
  { key: 'weekday_early_morning', label: '工作日 · 凌晨' },
  { key: 'weekday_morning', label: '工作日 · 上午' },
  { key: 'weekday_afternoon', label: '工作日 · 下午' },
  { key: 'weekday_night', label: '工作日 · 夜间' },
  { key: 'weekend_early_morning', label: '周末 · 凌晨' },
  { key: 'weekend_morning', label: '周末 · 上午' },
  { key: 'weekend_afternoon', label: '周末 · 下午' },
  { key: 'weekend_night', label: '周末 · 夜间' },
]

const SCENARIO_LABEL_MAP = Object.fromEntries(SCENARIO_OPTIONS.map(item => [item.key, item.label]))
const PAGE_SIZE = 6

const regionLabelMap = computed(() => Object.fromEntries(
  props.regions.map(item => [item.id, item.name || item.id]),
))

function formatRegionLabel(regionId) {
  if (!regionId) return '未标注地区'
  return regionLabelMap.value[regionId] || regionId
}

// ---- 上半区：保存当前方案表单状态 ----
const formName = ref('')
const formNote = ref('')
const saving = ref(false)

// ---- 导入 JSON 方案文件状态 ----
const importInputRef = ref(null)
const importing = ref(false)

// ---- 下半区：数据库方案列表与筛选分页状态 ----
const filterRegion = ref('')
const filterScenario = ref('')
const filterKeyword = ref('')
const offset = ref(0)
const items = ref([])
const total = ref(0)
const loadingList = ref(false)

// ---- 行内备注编辑与删除操作状态 ----
const editingId = ref(null)
const editingNote = ref('')
const busyPlanId = ref(null)

function handleExportPlanAssessment(plan, format) {
  errorMessage.value = ''
  const regionName = formatRegionLabel(plan?.region || props.activeRegionId)
  if (format === 'pdf') {
    const res = openPrintablePdfAssessmentReport(plan, { regionName })
    if (res.blocked) {
      errorMessage.value = '浏览器拦截了打印窗口，请允许当前站点弹窗后重试导出 PDF'
    } else {
      successMessage.value = `已打开方案 #${plan.id} 的可打印 PDF 评估报告窗口`
    }
    return
  }
  const res = downloadMarkdownAssessmentReport(plan, { regionName })
  successMessage.value = `已导出 Markdown 评估报告：${res.filename}`
}

function handleExportCurrentDraftAssessment(format) {
  if (!props.currentDraft) return
  errorMessage.value = ''
  const regionName = formatRegionLabel(props.activeRegionId)
  const planTitle = formName.value.trim() || suggestedPlanName.value
  if (format === 'pdf') {
    const res = openPrintablePdfAssessmentReport(props.currentDraft, { regionName, planTitle })
    if (res.blocked) {
      errorMessage.value = '浏览器拦截了打印窗口，请允许弹窗后重试'
    }
    return
  }
  const res = downloadMarkdownAssessmentReport(props.currentDraft, { regionName, planTitle })
  successMessage.value = `已导出当前草稿 Markdown 报告：${res.filename}`
}

// ---- 顶部统一反馈提示（展示 502 / 503 / 422 等中文提示或保存成功提示） ----
const errorMessage = ref('')
const successMessage = ref('')

// 列表请求的取消控制器：切换筛选、翻页或关闭弹窗时取消旧请求，防止迟到响应覆盖新状态
let listController = null

const suggestedPlanName = computed(() => {
  const draft = props.currentDraft
  return draft ? `${draft.scenarioLabel} · ${props.planStatus.label}` : ''
})

const currentPage = computed(() => Math.floor(offset.value / PAGE_SIZE) + 1)
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / PAGE_SIZE)))

function formatCoveragePct(rate) {
  if (rate == null || !Number.isFinite(rate)) return '未计算'
  return `${(rate * 100).toFixed(1)}%`
}

function formatCreatedAt(isoText) {
  if (!isoText) return '—'
  const dt = new Date(isoText)
  if (Number.isNaN(dt.getTime())) return String(isoText)
  return dt.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

// 从 FastAPI + PostgreSQL 加载方案列表
async function loadPlansList() {
  listController?.abort()
  const controller = new AbortController()
  listController = controller
  loadingList.value = true
  errorMessage.value = ''

  try {
    const data = await fetchPlans({
      region: filterRegion.value,
      scenario: filterScenario.value,
      keyword: filterKeyword.value,
      limit: PAGE_SIZE,
      offset: offset.value,
      signal: controller.signal,
    })
    if (controller.signal.aborted) return
    items.value = data.items
    total.value = data.total
  } catch (error) {
    if (error?.name === 'AbortError') return
    items.value = []
    total.value = 0
    errorMessage.value = error?.message || '加载方案列表失败'
  } finally {
    if (!controller.signal.aborted) {
      loadingList.value = false
    }
  }
}

// 点击「保存到数据库」：发 POST /api/plans，成功后回到第 1 页并刷新列表
async function handleCreatePlan() {
  const draft = props.currentDraft
  if (!draft || saving.value) return
  const trimmedName = formName.value.trim()
  if (!trimmedName) {
    errorMessage.value = '请先填写方案名称'
    return
  }

  saving.value = true
  errorMessage.value = ''
  successMessage.value = ''

  try {
    const saved = await createPlan({
      region: props.activeRegionId,
      name: trimmedName,
      scenario: draft.scenario,
      threshold_minutes: draft.thresholdMinutes,
      max_stations: draft.maxStations,
      selected_candidate_ids: draft.selectedCandidateIds,
      coverage_rate: draft.coverageRate,
      note: formNote.value.trim(),
      snapshot: draft.snapshot,
    })
    successMessage.value = `已保存至 PostgreSQL（方案 #${saved.id}：${saved.name}）`
    formNote.value = ''
    offset.value = 0
    await loadPlansList()
  } catch (error) {
    errorMessage.value = error?.message || '保存方案失败'
  } finally {
    saving.value = false
  }
}

// 触发隐藏文件选择框；选择后由 handleImportFileChange 读取并入库
function handleClickImport() {
  if (importing.value) return
  errorMessage.value = ''
  successMessage.value = ''
  importInputRef.value?.click()
}

// 读取用户选择的 JSON 方案文件：解析校验 → 归属地区核对 → POST /api/plans 入库
async function handleImportFileChange(event) {
  const file = event?.target?.files?.[0]
  event.target.value = ''
  if (!file) return

  importing.value = true
  errorMessage.value = ''
  successMessage.value = ''

  try {
    const text = await file.text()
    const { plan, warnings } = parsePlanImportJson(text)

    // 文件自带地区时必须已注册，否则方案回显时无处可去；未带地区则归入当前地图所在研究区
    let targetRegion = plan.region
    if (targetRegion && props.regions.length > 0 && !regionLabelMap.value[targetRegion]) {
      throw new Error(`文件中的研究区「${targetRegion}」未注册，无法导入`)
    }
    if (!targetRegion) {
      targetRegion = props.activeRegionId
      warnings.push(`文件未标注地区，已归入当前研究区「${formatRegionLabel(targetRegion)}」`)
    }

    const saved = await createPlan({ ...plan, region: targetRegion })
    filterRegion.value = targetRegion
    offset.value = 0
    await loadPlansList()
    const warningText = warnings.length > 0 ? `（${warnings.join('；')}）` : ''
    successMessage.value = `已导入并入库（方案 #${saved.id}：${saved.name} · ${formatRegionLabel(targetRegion)}）${warningText}`
  } catch (error) {
    errorMessage.value = error?.message || '导入方案失败'
  } finally {
    importing.value = false
  }
}

// 筛选或搜索变化时重置到第 1 页再请求
function handleApplyFilters() {
  offset.value = 0
  successMessage.value = ''
  loadPlansList()
}

function stepPage(delta) {
  const nextOffset = offset.value + delta * PAGE_SIZE
  if (nextOffset < 0 || nextOffset >= total.value) return
  offset.value = nextOffset
  loadPlansList()
}

// 行内局部更新备注（PATCH /api/plans/{id}，只传 note 一个字段）
function startEditNote(plan) {
  editingId.value = plan.id
  editingNote.value = plan.note || ''
  errorMessage.value = ''
  successMessage.value = ''
}

function cancelEditNote() {
  editingId.value = null
  editingNote.value = ''
}

async function handleSaveNote(planId) {
  busyPlanId.value = planId
  errorMessage.value = ''
  successMessage.value = ''
  try {
    const updated = await patchPlan(planId, { note: editingNote.value.trim() })
    items.value = items.value.map(item => (item.id === planId ? updated : item))
    editingId.value = null
    editingNote.value = ''
    successMessage.value = `已局部更新方案 #${planId} 的备注`
  } catch (error) {
    errorMessage.value = error?.message || '更新备注失败'
  } finally {
    busyPlanId.value = null
  }
}

// 删除单条方案（DELETE /api/plans/{id}）
async function handleDeletePlan(plan) {
  busyPlanId.value = plan.id
  errorMessage.value = ''
  successMessage.value = ''
  try {
    await deletePlan(plan.id)
    successMessage.value = `已删除方案 #${plan.id}（${plan.name}）`
    // 若删掉的是当前页最后一条且不在第 1 页，则自动回退上一页
    if (items.value.length === 1 && offset.value >= PAGE_SIZE) {
      offset.value -= PAGE_SIZE
    }
    await loadPlansList()
  } catch (error) {
    errorMessage.value = error?.message || '删除方案失败'
  } finally {
    busyPlanId.value = null
  }
}

// 弹窗打开时预填建议方案名并拉取最新列表；关闭时取消在途请求
watch(
  () => props.open,
  isOpen => {
    if (isOpen) {
      formName.value = suggestedPlanName.value
      formNote.value = ''
      errorMessage.value = ''
      successMessage.value = ''
      editingId.value = null
      filterRegion.value = props.activeRegionId
      offset.value = 0
      loadPlansList()
    } else {
      listController?.abort()
    }
  },
)

// 弹窗开着时切换研究区：列表跟随切到新地区，避免看到上一地区的方案
watch(
  () => props.activeRegionId,
  nextRegionId => {
    if (!props.open || nextRegionId === filterRegion.value) return
    filterRegion.value = nextRegionId
    offset.value = 0
    loadPlansList()
  },
)

watch(suggestedPlanName, (suggestedName, previousName) => {
  if (props.open && (!formName.value || formName.value === previousName)) {
    formName.value = suggestedName
  }
})

function handleKeydown(event) {
  if (props.open && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  listController?.abort()
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="props.open"
      class="plans-modal-backdrop"
      role="presentation"
      @click.self="emit('close')"
    >
      <section
        class="plans-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="plans-modal-title"
      >
        <!-- 弹窗标题栏 -->
        <header class="plans-modal-head">
          <div>
            <h2 id="plans-modal-title" class="plans-modal-title">选址方案库</h2>
          </div>
          <button
            type="button"
            class="plans-close-btn"
            aria-label="关闭方案库弹窗"
            @click="emit('close')"
          >
            ×
          </button>
        </header>

        <!-- 状态提示栏：502 / 503 / 422 或成功提示 -->
        <div v-if="errorMessage" class="plans-banner is-error" role="alert">
          {{ errorMessage }}
        </div>
        <div v-else-if="successMessage" class="plans-banner is-success" role="status">
          {{ successMessage }}
        </div>

        <!-- 上半区：保存当前地图方案到数据库 -->
        <section class="plans-save-box" aria-label="保存当前选址方案">
          <div class="save-plan-context" role="status">
            <span>{{ props.currentDraft ? '待保存方案' : '当前选址' }}</span>
            <strong>{{ props.planStatus.label }}</strong>
            <span class="meta-chip">归属地区 {{ formatRegionLabel(props.activeRegionId) }}</span>
          </div>
          <template v-if="props.currentDraft">
            <div class="save-meta-row">
              <span class="meta-chip">{{ props.currentDraft.scenarioLabel }}</span>
              <span class="meta-chip">车程阈值 {{ props.currentDraft.thresholdMinutes }} 分钟</span>
              <span class="meta-chip">新增上限 {{ props.currentDraft.maxStations }} 站</span>
              <span class="meta-chip">需求覆盖率 {{ formatCoveragePct(props.currentDraft.coverageRate) }}</span>
              <span class="meta-chip">拟新增 {{ props.currentDraft.selectedCandidateIds.length }} 站</span>
            </div>

            <form class="save-form-row" @submit.prevent="handleCreatePlan">
              <input
                v-model="formName"
                type="text"
                class="plans-input is-name"
                maxlength="100"
                placeholder="输入方案名称，如：工作日夜间西区补盲"
                aria-label="方案名称"
              />
              <input
                v-model="formNote"
                type="text"
                class="plans-input is-note"
                maxlength="500"
                placeholder="备注（可选，如：优先靠近居民区）"
                aria-label="方案备注"
              />
              <button
                type="submit"
                class="plans-primary-btn"
                :disabled="saving"
              >
                {{ saving ? '保存中…' : '保存到数据库' }}
              </button>
              <button
                type="button"
                class="plans-ghost-btn"
                title="导出当前地图方案的 Markdown 规划评估报告"
                @click="handleExportCurrentDraftAssessment('md')"
              >
                MD 报告
              </button>
              <button
                type="button"
                class="plans-ghost-btn"
                title="打开当前地图方案的可打印 PDF 评估报告"
                @click="handleExportCurrentDraftAssessment('pdf')"
              >
                打印 PDF
              </button>
            </form>
          </template>
          <p v-else class="save-plan-note">当前选址有结果后即可保存。</p>
        </section>

        <!-- 下半区：筛选搜索 + 已保存方案列表 + 分页 -->
        <section class="plans-list-box" aria-label="已保存选址方案列表">
          <div class="list-toolbar">
            <select
              v-model="filterRegion"
              class="plans-select"
              aria-label="按地区筛选"
              @change="handleApplyFilters"
            >
              <option value="">全部地区</option>
              <option v-for="reg in props.regions" :key="reg.id" :value="reg.id">
                {{ reg.name || reg.id }}
              </option>
            </select>

            <select
              v-model="filterScenario"
              class="plans-select"
              aria-label="按情景筛选"
              @change="handleApplyFilters"
            >
              <option value="">全部情景</option>
              <option v-for="opt in SCENARIO_OPTIONS" :key="opt.key" :value="opt.key">
                {{ opt.label }}
              </option>
            </select>

            <input
              v-model="filterKeyword"
              type="search"
              class="plans-input is-search"
              placeholder="按方案名或备注搜索…"
              aria-label="关键词搜索"
              @keyup.enter="handleApplyFilters"
            />

            <button
              type="button"
              class="plans-ghost-btn"
              :disabled="loadingList"
              @click="handleApplyFilters"
            >
              查询
            </button>

            <button
              type="button"
              class="plans-ghost-btn"
              :disabled="importing"
              @click="handleClickImport"
            >
              {{ importing ? '导入中…' : '导入 JSON' }}
            </button>
            <input
              ref="importInputRef"
              type="file"
              accept="application/json,.json"
              class="plans-hidden-file"
              aria-hidden="true"
              tabindex="-1"
              @change="handleImportFileChange"
            />

            <span class="list-total-text">共 {{ total }} 条</span>
          </div>

          <div v-if="loadingList" class="list-empty-state">
            正在从 PostgreSQL 加载方案列表…
          </div>

          <div v-else-if="items.length === 0" class="list-empty-state">
            没有匹配的已保存方案。
          </div>

          <ul v-else class="plans-list">
            <li
              v-for="plan in items"
              :key="plan.id"
              class="plan-row"
            >
              <div class="plan-main">
                <div class="plan-title-line">
                  <span class="plan-id">#{{ plan.id }}</span>
                  <strong class="plan-name">{{ plan.name }}</strong>
                  <span class="plan-tag is-region">{{ formatRegionLabel(plan.region) }}</span>
                  <span class="plan-tag">{{ SCENARIO_LABEL_MAP[plan.scenario] || plan.scenario }}</span>
                  <span class="plan-metric">覆盖率 {{ formatCoveragePct(plan.coverage_rate) }}</span>
                  <span class="plan-time">{{ formatCreatedAt(plan.created_at) }}</span>
                </div>

                <div class="plan-sub-line">
                  <span>阈值 {{ plan.threshold_minutes }} 分 · 预算 {{ plan.max_stations }} 站</span>
                  <span>
                    · 候选：{{ plan.selected_candidate_ids?.length ? plan.selected_candidate_ids.join(', ') : '无' }}
                  </span>
                </div>

                <!-- 备注展示或行内 PATCH 编辑态 -->
                <div v-if="editingId === plan.id" class="plan-edit-row">
                  <input
                    v-model="editingNote"
                    type="text"
                    class="plans-input is-edit-note"
                    maxlength="500"
                    placeholder="输入新备注…"
                    @keyup.enter="handleSaveNote(plan.id)"
                  />
                  <button
                    type="button"
                    class="plans-mini-btn is-confirm"
                    :disabled="busyPlanId === plan.id"
                    @click="handleSaveNote(plan.id)"
                  >
                    保存备注
                  </button>
                  <button
                    type="button"
                    class="plans-mini-btn"
                    :disabled="busyPlanId === plan.id"
                    @click="cancelEditNote"
                  >
                    取消
                  </button>
                </div>
                <p v-else class="plan-note-line">
                  备注：{{ plan.note || '（无备注）' }}
                </p>
              </div>

              <div class="plan-actions">
                <button
                  type="button"
                  class="plans-mini-btn is-confirm"
                  :disabled="busyPlanId === plan.id"
                  @click="emit('apply-plan', plan)"
                >
                  加载到地图
                </button>
                <button
                  type="button"
                  class="plans-mini-btn"
                  :disabled="busyPlanId === plan.id"
                  @click="downloadPlanReport(plan, 'json')"
                >
                  JSON
                </button>
                <button
                  type="button"
                  class="plans-mini-btn"
                  :disabled="busyPlanId === plan.id"
                  @click="downloadPlanReport(plan, 'csv')"
                >
                  CSV
                </button>
                <button
                  type="button"
                  class="plans-mini-btn"
                  :disabled="busyPlanId === plan.id"
                  title="导出 Markdown 选址规划评估报告"
                  @click="handleExportPlanAssessment(plan, 'md')"
                >
                  MD报告
                </button>
                <button
                  type="button"
                  class="plans-mini-btn"
                  :disabled="busyPlanId === plan.id"
                  title="打开可打印 A4 PDF 评估报告"
                  @click="handleExportPlanAssessment(plan, 'pdf')"
                >
                  PDF
                </button>
                <button
                  type="button"
                  class="plans-mini-btn"
                  :disabled="busyPlanId === plan.id"
                  @click="startEditNote(plan)"
                >
                  改备注
                </button>
                <button
                  type="button"
                  class="plans-mini-btn is-danger"
                  :disabled="busyPlanId === plan.id"
                  @click="handleDeletePlan(plan)"
                >
                  {{ busyPlanId === plan.id ? '处理中…' : '删除' }}
                </button>
              </div>
            </li>
          </ul>

          <footer class="list-pager">
            <button
              type="button"
              class="plans-ghost-btn"
              :disabled="loadingList || offset === 0"
              @click="stepPage(-1)"
            >
              上一页
            </button>
            <span class="pager-info">第 {{ currentPage }} / {{ totalPages }} 页</span>
            <button
              type="button"
              class="plans-ghost-btn"
              :disabled="loadingList || offset + PAGE_SIZE >= total"
              @click="stepPage(1)"
            >
              下一页
            </button>
          </footer>
        </section>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.plans-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(15, 23, 42, 0.42);
  backdrop-filter: blur(6px);
}

.plans-modal-dialog {
  width: min(820px, calc(100vw - 48px));
  max-height: calc(100vh - 64px);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px 20px;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(20px) saturate(160%);
  box-shadow: 0 22px 48px rgba(15, 23, 42, 0.18);
  color: #0f172a;
  overflow: hidden;
}

.plans-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.plans-modal-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: #0f172a;
}

.plans-close-btn {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: transparent;
  color: #475569;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.plans-close-btn:hover {
  background: rgba(148, 163, 184, 0.16);
  color: #0f172a;
}

.plans-banner {
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12.5px;
  line-height: 1.45;
}

.plans-banner.is-error {
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.28);
  color: #b91c1c;
}

.plans-banner.is-success {
  background: rgba(16, 185, 129, 0.1);
  border: 1px solid rgba(16, 185, 129, 0.28);
  color: #047857;
}

.plans-save-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid rgba(37, 99, 235, 0.18);
  background: rgba(37, 99, 235, 0.04);
}

.save-meta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.save-plan-context {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
}

.save-plan-context strong { font-size: 14px; }

.save-plan-note {
  margin: 0;
  font-size: 12px;
}

.meta-chip {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.85);
  border: 1px solid rgba(148, 163, 184, 0.28);
  font-size: 11.5px;
  color: #334155;
  font-variant-numeric: tabular-nums;
}

.save-form-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.plans-input,
.plans-select {
  height: 34px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.42);
  background: #ffffff;
  color: #0f172a;
  font-size: 12.5px;
  outline: none;
}

.plans-input:focus,
.plans-select:focus {
  border-color: #2563eb;
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.15);
}

.plans-input.is-name {
  flex: 1.2;
}

.plans-input.is-note {
  flex: 1;
}

.plans-input.is-search {
  flex: 1;
}

.plans-primary-btn {
  height: 34px;
  padding: 0 14px;
  border-radius: 8px;
  border: none;
  background: #2563eb;
  color: #ffffff;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.plans-primary-btn:hover:not(:disabled) {
  background: #1d4ed8;
}

.plans-primary-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.plans-list-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  flex: 1;
}

.list-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.plans-hidden-file {
  display: none;
}

.list-total-text {
  margin-left: auto;
  font-size: 12px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.plans-ghost-btn {
  height: 34px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.42);
  background: #ffffff;
  color: #1e293b;
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
}

.plans-ghost-btn:hover:not(:disabled) {
  border-color: #2563eb;
  color: #2563eb;
}

.plans-ghost-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.list-empty-state {
  padding: 28px 16px;
  text-align: center;
  font-size: 13px;
  color: #64748b;
  border: 1px dashed rgba(148, 163, 184, 0.4);
  border-radius: 10px;
}

.plans-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  max-height: 320px;
}

.plan-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(248, 250, 252, 0.9);
}

.plan-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.plan-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;
}

.plan-id {
  font-size: 11.5px;
  font-weight: 600;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
}

.plan-name {
  font-weight: 600;
  color: #0f172a;
}

.plan-tag {
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
  font-size: 11px;
}

.plan-tag.is-region {
  background: rgba(15, 118, 110, 0.12);
  color: #0f766e;
}

.plan-metric {
  font-size: 12px;
  color: #0f766e;
  font-variant-numeric: tabular-nums;
}

.plan-time {
  margin-left: auto;
  font-size: 11.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.plan-sub-line {
  font-size: 12px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.plan-note-line {
  margin: 0;
  font-size: 12px;
  color: #334155;
}

.plan-edit-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
}

.plans-input.is-edit-note {
  flex: 1;
  height: 28px;
  font-size: 12px;
}

.plan-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.plans-mini-btn {
  height: 28px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.4);
  background: #ffffff;
  color: #334155;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.plans-mini-btn:hover:not(:disabled) {
  border-color: #2563eb;
  color: #2563eb;
}

.plans-mini-btn.is-confirm {
  border-color: #2563eb;
  background: #2563eb;
  color: #ffffff;
}

.plans-mini-btn.is-danger:hover:not(:disabled) {
  border-color: #dc2626;
  color: #dc2626;
}

.plans-mini-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.list-pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

.pager-info {
  font-size: 12px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

/* 适配 Atlas 暗夜黑主题（:root[data-theme="dark"]） */
:global(:root[data-theme="dark"]) .plans-modal-dialog {
  background: rgba(15, 23, 42, 0.94);
  border-color: rgba(148, 163, 184, 0.24);
  color: #e2e8f0;
}

:global(:root[data-theme="dark"]) .plans-modal-title,
:global(:root[data-theme="dark"]) .plan-name {
  color: #f8fafc;
}

:global(:root[data-theme="dark"]) .plan-sub-line,
:global(:root[data-theme="dark"]) .plan-note-line,
:global(:root[data-theme="dark"]) .pager-info {
  color: #94a3b8;
}

:global(:root[data-theme="dark"]) .plans-save-box {
  background: rgba(37, 99, 235, 0.12);
  border-color: rgba(96, 165, 250, 0.28);
}

:global(:root[data-theme="dark"]) .meta-chip,
:global(:root[data-theme="dark"]) .plan-row {
  background: rgba(30, 41, 59, 0.85);
  border-color: rgba(148, 163, 184, 0.22);
  color: #cbd5e1;
}

:global(:root[data-theme="dark"]) .plans-input,
:global(:root[data-theme="dark"]) .plans-select,
:global(:root[data-theme="dark"]) .plans-ghost-btn,
:global(:root[data-theme="dark"]) .plans-mini-btn {
  background: rgba(15, 23, 42, 0.9);
  border-color: rgba(148, 163, 184, 0.32);
  color: #e2e8f0;
}
</style>
