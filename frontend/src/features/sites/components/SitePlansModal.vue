<script setup>
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createPlan, deletePlan, fetchPlans, patchPlan } from '../api/plansApi.js'
import { coverageLabel } from '../models/planCoverage.js'
import { downloadPlanReport } from '../models/planExport.js'
import { parsePlanImportJson } from '../models/planImport.js'
import {
  downloadMarkdownAssessmentReport,
  openPrintablePdfAssessmentReport,
} from '../models/siteReportBuilder.js'

const RegionImportWizard = defineAsyncComponent(() => import('./RegionImportWizard.vue'))

// 商用级双工作区「方案与导入」控制台：
// - 工作区 1（选址方案库）：左栏当前地图方案归档 + 右栏 PostgreSQL 方案资产库（CRUD + 报告导出 + JSON 导入）
// - 工作区 2（导入新地区）：三步式多城市资料采集、模拟补齐、深度体检与一键 ETL 注册向导

const props = defineProps({
  restoreMessage: { type: String, default: '' },
  restorePending: Boolean,
  regionRefreshError: { type: String, default: '' },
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
  // 初始打开的页签：'plans'（选址方案库）| 'region-import'（导入新地区）
  initialTab: {
    type: String,
    default: 'plans',
  },
  // 全局暗色主题标记（由 App.vue 同步传入，避免 scoped CSS 下 :global(:root[data-theme="dark"]) 编译失效）
  darkTheme: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits(['close', 'apply-plan', 'cancel-restore', 'region-imported'])

const activeModalTab = ref(props.initialTab === 'region-import' ? 'region-import' : 'plans')

watch(
  () => [props.open, props.initialTab],
  ([isOpen, nextTab]) => {
    if (isOpen) {
      activeModalTab.value = nextTab === 'region-import' ? 'region-import' : 'plans'
    }
  },
  { immediate: true },
)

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

// ---- 左栏：保存当前地图方案表单状态 ----
const formName = ref('')
const formNote = ref('')
const saving = ref(false)

// ---- 导入 JSON 方案文件状态 ----
const importInputRef = ref(null)
const importing = ref(false)

// ---- 右栏：数据库方案列表与筛选分页状态 ----
const filterRegion = ref('')
const filterScenario = ref('')
const filterKeyword = ref('')
const offset = ref(0)
const items = ref([])
const total = ref(0)
const loadingList = ref(false)

// ---- 行内备注编辑、导出下拉菜单、删除二次确认与新入库高亮 ----
const editingId = ref(null)
const editingNote = ref('')
const busyPlanId = ref(null)
const openExportMenuId = ref(null)
const pendingDeleteId = ref(null)
const recentlySavedId = ref(null)

// ---- 顶部统一反馈提示 ----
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
const hasActiveFilters = computed(() => Boolean(
  filterRegion.value || filterScenario.value || filterKeyword.value.trim(),
))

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

function toggleExportMenu(planId) {
  pendingDeleteId.value = null
  openExportMenuId.value = openExportMenuId.value === planId ? null : planId
}

function closeRowPopovers() {
  openExportMenuId.value = null
  pendingDeleteId.value = null
}

function handleExportPlanFile(plan, format) {
  closeRowPopovers()
  downloadPlanReport(plan, format)
  successMessage.value = `已导出方案 #${plan.id} 的 ${format.toUpperCase()} 文件`
}

function handleExportPlanAssessment(plan, format) {
  closeRowPopovers()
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
    } else {
      successMessage.value = '已打开当前地图方案的可打印 PDF 评估报告窗口'
    }
    return
  }
  const res = downloadMarkdownAssessmentReport(props.currentDraft, { regionName, planTitle })
  successMessage.value = `已导出当前草稿 Markdown 报告：${res.filename}`
}

// 从 FastAPI + PostgreSQL 加载方案列表
async function loadPlansList() {
  if (props.restorePending) emit('cancel-restore')
  listController?.abort()
  const controller = new AbortController()
  listController = controller
  loadingList.value = true
  errorMessage.value = ''
  closeRowPopovers()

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

// 点击「保存到方案库」：发 POST /api/plans，成功后回到第 1 页并高亮新方案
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
    recentlySavedId.value = saved.id
    successMessage.value = `已归档至方案库（#${saved.id} · ${saved.name}）`
    formNote.value = ''
    filterRegion.value = props.activeRegionId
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
    recentlySavedId.value = saved.id
    filterRegion.value = targetRegion
    filterScenario.value = ''
    filterKeyword.value = ''
    offset.value = 0
    await loadPlansList()
    const warningText = warnings.length > 0 ? `（${warnings.join('；')}）` : ''
    successMessage.value = `已导入方案 #${saved.id}（${saved.name} · ${formatRegionLabel(targetRegion)}）${warningText}`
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

function handleResetFilters() {
  filterRegion.value = ''
  filterScenario.value = ''
  filterKeyword.value = ''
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
  closeRowPopovers()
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
    successMessage.value = `已更新方案 #${planId} 的备注`
  } catch (error) {
    errorMessage.value = error?.message || '更新备注失败'
  } finally {
    busyPlanId.value = null
  }
}

// 删除单条方案（两步行内确认，避免原生 confirm 弹窗打断节奏）
function requestDeletePlan(planId) {
  openExportMenuId.value = null
  pendingDeleteId.value = planId
}

async function handleDeletePlan(plan) {
  if (props.restorePending) emit('cancel-restore')
  busyPlanId.value = plan.id
  pendingDeleteId.value = null
  errorMessage.value = ''
  successMessage.value = ''
  try {
    await deletePlan(plan.id)
    if (recentlySavedId.value === plan.id) {
      recentlySavedId.value = null
    }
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

// 弹窗打开时预填建议方案名并仅在选址方案库页签拉取列表；关闭时取消在途请求
watch(
  () => [props.open, activeModalTab.value],
  ([isOpen, tab]) => {
    closeRowPopovers()
    if (tab !== 'plans') emit('cancel-restore')
    if (isOpen && tab === 'plans') {
      formName.value = suggestedPlanName.value
      formNote.value = ''
      errorMessage.value = ''
      successMessage.value = ''
      editingId.value = null
      recentlySavedId.value = null
      filterRegion.value = props.activeRegionId
      offset.value = 0
      loadPlansList()
    } else if (!isOpen) {
      listController?.abort()
    }
  },
  { immediate: true },
)

// 弹窗开着且在方案库页签时切换研究区：列表跟随切到新地区
watch(
  () => props.activeRegionId,
  nextRegionId => {
    if (!props.open || activeModalTab.value !== 'plans' || nextRegionId === filterRegion.value) return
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
  if (!props.open || event.key !== 'Escape') return
  if (openExportMenuId.value !== null || pendingDeleteId.value !== null) {
    event.preventDefault()
    event.stopPropagation()
    closeRowPopovers()
    return
  }
  event.preventDefault()
  event.stopPropagation()
  emit('close')
}

function handleDocumentClick(event) {
  if (openExportMenuId.value === null) return
  if (!event.target?.closest?.('.plan-export-wrap')) {
    openExportMenuId.value = null
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('click', handleDocumentClick)
})

onBeforeUnmount(() => {
  listController?.abort()
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('click', handleDocumentClick)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="props.open"
      class="plans-modal-backdrop"
      :class="{ 'is-dark': props.darkTheme }"
      role="presentation"
      @click.self="emit('close')"
    >
      <div class="plans-glass-bezel">
        <section
          class="plans-studio-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="plans-modal-title"
        >
        <!-- 一体化商用控制台顶栏：双工作区无缝切换，固定画幅零跳变 -->
        <header class="plans-studio-head">
          <div class="plans-head-left">
            <div class="plans-brand-mark" aria-hidden="true">
              <svg viewBox="0 0 20 20" width="16" height="16" fill="none">
                <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" stroke="currentColor" stroke-width="1.5" />
                <path d="M2.5 8h15M8 8v8.5" stroke="currentColor" stroke-width="1.4" />
              </svg>
            </div>
            <div class="plans-head-titles">
              <h2 id="plans-modal-title" class="plans-modal-title">方案与地区工作台</h2>
            </div>

            <div class="plans-tab-switch" role="tablist" aria-label="方案与地区导入切换">
              <button
                type="button"
                role="tab"
                class="plans-tab-btn"
                :class="{ 'is-active': activeModalTab === 'plans' }"
                :aria-selected="activeModalTab === 'plans'"
                @click="activeModalTab = 'plans'"
              >
                <span>选址方案库</span>
                <span v-if="total > 0" class="plans-tab-count">{{ total }}</span>
              </button>
              <button
                type="button"
                role="tab"
                class="plans-tab-btn"
                :class="{ 'is-active': activeModalTab === 'region-import' }"
                :aria-selected="activeModalTab === 'region-import'"
                @click="activeModalTab = 'region-import'"
              >
                <span>导入新地区</span>
              </button>
            </div>
          </div>

          <div class="plans-head-right">
            <span class="plans-region-pill" title="当前地图所在研究区">
              <span class="plans-region-dot" aria-hidden="true"></span>
              <span>{{ formatRegionLabel(props.activeRegionId) }}</span>
            </span>
            <button
              type="button"
              class="plans-close-btn"
              aria-label="关闭方案与地区工作台"
              @click="emit('close')"
            >
              ×
            </button>
          </div>
        </header>

        <!-- 工作区 2：导入新地区（三步商用引导工作流） -->
        <p v-if="regionRefreshError" role="alert" class="plans-banner is-error">{{ regionRefreshError }}</p>
        <RegionImportWizard
          v-if="activeModalTab === 'region-import'"
          :dark-theme="props.darkTheme"
          @region-imported="payload => emit('region-imported', payload)"
        />

        <!-- 工作区 1：选址方案库（左 340px 当前工作区归档卡 + 右自适应方案资产表） -->
        <div v-else class="plans-workspace">
          <!-- 全局反馈条 -->
          <div v-if="restoreMessage" class="plans-banner" role="status">
            <span>{{ restoreMessage }}</span>
            <button type="button" class="plans-mini-btn" @click="emit('cancel-restore')">{{ restorePending ? '取消' : '关闭' }}</button>
          </div>
          <div v-if="errorMessage" class="plans-banner is-error" role="alert">
            <span>{{ errorMessage }}</span>
            <button type="button" class="plans-banner-close" aria-label="关闭提示" @click="errorMessage = ''">×</button>
          </div>
          <div v-else-if="successMessage" class="plans-banner is-success" role="status">
            <span>{{ successMessage }}</span>
            <button type="button" class="plans-banner-close" aria-label="关闭提示" @click="successMessage = ''">×</button>
          </div>

          <div class="plans-split-body">
            <!-- 左栏：当前地图选址快照与归档操作 -->
            <aside class="plans-draft-column" aria-label="当前地图选址归档">
              <div class="draft-panel-head">
                <span class="draft-eyebrow">当前地图工作区</span>
                <strong class="draft-status-title">{{ props.planStatus.label }}</strong>
              </div>

              <template v-if="props.currentDraft">
                <div class="draft-tag-row">
                  <span class="draft-pill is-region">{{ formatRegionLabel(props.activeRegionId) }}</span>
                  <span class="draft-pill">{{ props.currentDraft.scenarioLabel }}</span>
                </div>

                <!-- 2×2 核心指标网格 -->
                <div class="draft-kpi-grid">
                  <div class="draft-kpi-cell is-accent">
                    <span class="draft-kpi-label">{{ coverageLabel(currentDraft.snapshot?.coverage?.basis) }}</span>
                    <strong class="draft-kpi-val">{{ formatCoveragePct(props.currentDraft.coverageRate) }}</strong>
                  </div>
                  <div class="draft-kpi-cell">
                    <span class="draft-kpi-label">拟新增站点</span>
                    <strong class="draft-kpi-val">{{ props.currentDraft.selectedCandidateIds.length }} 座</strong>
                  </div>
                  <div class="draft-kpi-cell">
                    <span class="draft-kpi-label">车程阈值</span>
                    <strong class="draft-kpi-val">{{ props.currentDraft.thresholdMinutes }} 分钟</strong>
                  </div>
                  <div class="draft-kpi-cell">
                    <span class="draft-kpi-label">预算上限</span>
                    <strong class="draft-kpi-val">{{ props.currentDraft.maxStations }} 站</strong>
                  </div>
                </div>

                <!-- 归档表单 -->
                <form class="draft-save-form" @submit.prevent="handleCreatePlan">
                  <label class="draft-field">
                    <span>方案名称</span>
                    <input
                      v-model="formName"
                      type="text"
                      class="plans-input"
                      maxlength="100"
                      placeholder="例如：工作日夜间西区补盲方案"
                    />
                  </label>
                  <label class="draft-field">
                    <span>备注说明（可选）</span>
                    <textarea
                      v-model="formNote"
                      rows="2"
                      class="plans-textarea"
                      maxlength="500"
                      placeholder="记录本轮选址口径、优先级或复核要点…"
                    ></textarea>
                  </label>
                  <button
                    type="submit"
                    class="plans-primary-btn is-full"
                    :disabled="saving"
                  >
                    {{ saving ? '正在归档至数据库…' : '保存当前方案到方案库' }}
                  </button>
                </form>

                <!-- 次级导出操作 -->
                <div class="draft-export-box">
                  <span class="draft-export-label">直接导出当前草稿评估报告</span>
                  <div class="draft-export-actions">
                    <button
                      type="button"
                      class="plans-ghost-btn is-flex"
                      title="导出当前地图方案的 Markdown 规划评估报告"
                      @click="handleExportCurrentDraftAssessment('md')"
                    >
                      Markdown 报告
                    </button>
                    <button
                      type="button"
                      class="plans-ghost-btn is-flex"
                      title="打开当前地图方案的可打印 A4 PDF 评估报告"
                      @click="handleExportCurrentDraftAssessment('pdf')"
                    >
                      打印 PDF
                    </button>
                  </div>
                </div>
              </template>

              <div v-else class="draft-empty-card">
                <div class="draft-empty-icon" aria-hidden="true">◎</div>
                <strong>当前地图尚未生成选址方案</strong>
                <p>请先在主图运行智能选址或手动点选候选站，完成后可在此一键归档；也可以直接从右侧加载历史方案，或导入 JSON 方案文件。</p>
                <button
                  type="button"
                  class="plans-ghost-btn is-full"
                  @click="activeModalTab = 'region-import'"
                >
                  想要开拓新城市？去导入新地区 →
                </button>
              </div>
            </aside>

            <!-- 右栏：已存方案资产表 -->
            <section class="plans-archive-column" aria-label="已保存选址方案资产库">
              <div class="archive-toolbar">
                <div class="archive-filters">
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

                  <div class="archive-search-wrap">
                    <input
                      v-model="filterKeyword"
                      type="search"
                      class="plans-input is-search"
                      placeholder="搜索方案名或备注，回车查询…"
                      aria-label="关键词搜索"
                      @keyup.enter="handleApplyFilters"
                      @search="handleApplyFilters"
                    />
                  </div>

                  <button
                    type="button"
                    class="plans-ghost-btn"
                    :disabled="loadingList"
                    @click="handleApplyFilters"
                  >
                    筛选
                  </button>
                </div>

                <div class="archive-tools-right">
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
                </div>
              </div>

              <!-- 列表状态与卡片流 -->
              <div class="archive-list-scroll">
                <div v-if="loadingList" class="archive-empty-state">
                  正在从 PostgreSQL 加载方案库…
                </div>

                <div v-else-if="items.length === 0" class="archive-empty-state">
                  <p class="archive-empty-title">暂无匹配的已保存方案</p>
                  <p class="archive-empty-desc">
                    {{ hasActiveFilters ? '当前筛选条件下没有找到方案，可清除筛选查看全部地区方案。' : '在左侧保存当前地图选址，或点击右上角「导入 JSON」载入已有方案。' }}
                  </p>
                  <button
                    v-if="hasActiveFilters"
                    type="button"
                    class="plans-ghost-btn"
                    @click="handleResetFilters"
                  >
                    重置全部筛选条件
                  </button>
                </div>

                <ul v-else class="plans-list">
                  <li
                    v-for="(plan, planIdx) in items"
                    :key="plan.id"
                    class="plan-card"
                    :class="{ 'is-highlight': recentlySavedId === plan.id }"
                  >
                    <div class="plan-card-main">
                      <div class="plan-card-top">
                        <span class="plan-id">#{{ plan.id }}</span>
                        <strong class="plan-name">{{ plan.name }}</strong>
                        <span class="plan-badge is-region">{{ formatRegionLabel(plan.region) }}</span>
                        <span class="plan-badge">{{ SCENARIO_LABEL_MAP[plan.scenario] || plan.scenario }}</span>
                      </div>

                      <div class="plan-card-metrics">
                        <span class="plan-kpi-strong">{{ coverageLabel(plan.snapshot?.coverage?.basis) }} {{ formatCoveragePct(plan.coverage_rate) }}</span>
                        <span class="plan-dot">·</span>
                        <span>阈值 {{ plan.threshold_minutes }} 分钟</span>
                        <span class="plan-dot">·</span>
                        <span>预算 {{ plan.max_stations }} 站</span>
                        <span class="plan-dot">·</span>
                        <span>已选 {{ plan.selected_candidate_ids?.length || 0 }} 处</span>
                        <span class="plan-dot">·</span>
                        <span class="plan-time">{{ formatCreatedAt(plan.created_at) }}</span>
                      </div>

                      <div v-if="plan.selected_candidate_ids?.length" class="plan-candidates-line">
                        候选站点：{{ plan.selected_candidate_ids.join('、') }}
                      </div>

                      <div v-if="plan.snapshot?.constraints" class="plan-candidates-line">
                        预算 {{ plan.snapshot.constraints.maxBudgetWan ?? '—' }} 万元 · 配变 {{ plan.snapshot.constraints.maxTotalTransformerKva ?? '—' }} kVA ·
                        排队 {{ plan.snapshot.constraints.maxQueueMinutes ?? '—' }} 分钟 · 间距 {{ plan.snapshot.constraints.stationClearanceM ?? '—' }} 米
                      </div>
                      <div v-if="plan.threshold_minutes !== 10" class="plan-candidates-line">
                        以上为原方案快照。重算将生成独立草稿，另存后入库。
                      </div>

                      <!-- 备注展示或行内 PATCH 编辑态 -->
                      <div v-if="editingId === plan.id" class="plan-edit-row">
                        <input
                          v-model="editingNote"
                          type="text"
                          class="plans-input is-edit-note"
                          maxlength="500"
                          placeholder="输入方案备注…"
                          @keyup.enter="handleSaveNote(plan.id)"
                        />
                        <button
                          type="button"
                          class="plans-mini-btn is-primary"
                          :disabled="busyPlanId === plan.id"
                          @click="handleSaveNote(plan.id)"
                        >
                          保存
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
                        <span>{{ plan.note || '无备注' }}</span>
                      </p>
                    </div>

                    <!-- 收敛后的动作区：1 个主按钮 + 导出下拉菜单 + 改备注 + 行内确认删除 -->
                    <div class="plan-card-actions">
                      <button
                        type="button"
                        class="plans-mini-btn is-primary"
                        :disabled="restorePending || busyPlanId === plan.id"
                        @click="emit('apply-plan', plan)"
                      >
                        {{ plan.threshold_minutes === 10 ? '加载到地图' : '按 10 分钟重算' }}
                      </button>

                      <div class="plan-export-wrap">
                        <button
                          type="button"
                          class="plans-mini-btn"
                          :class="{ 'is-active': openExportMenuId === plan.id }"
                          :disabled="busyPlanId === plan.id"
                          :aria-expanded="openExportMenuId === plan.id"
                          @click.stop="toggleExportMenu(plan.id)"
                        >
                          导出 ▾
                        </button>
                        <div
                          v-if="openExportMenuId === plan.id"
                          class="plan-export-menu"
                          :class="{ 'is-up': items.length >= 3 && planIdx >= items.length - 2 }"
                          role="menu"
                          @click.stop
                        >
                          <button type="button" role="menuitem" class="plan-menu-item" @click="handleExportPlanAssessment(plan, 'pdf')">
                            <span>打印 A4 评估报告</span>
                            <small>PDF</small>
                          </button>
                          <button type="button" role="menuitem" class="plan-menu-item" @click="handleExportPlanAssessment(plan, 'md')">
                            <span>规划评估文档</span>
                            <small>MD</small>
                          </button>
                          <div class="plan-menu-divider"></div>
                          <button type="button" role="menuitem" class="plan-menu-item" @click="handleExportPlanFile(plan, 'json')">
                            <span>标准方案快照</span>
                            <small>JSON</small>
                          </button>
                          <button type="button" role="menuitem" class="plan-menu-item" @click="handleExportPlanFile(plan, 'csv')">
                            <span>选址点位明细表</span>
                            <small>CSV</small>
                          </button>
                        </div>
                      </div>

                      <button
                        type="button"
                        class="plans-mini-btn"
                        :disabled="busyPlanId === plan.id"
                        @click="startEditNote(plan)"
                      >
                        改备注
                      </button>

                      <template v-if="pendingDeleteId === plan.id">
                        <button
                          type="button"
                          class="plans-mini-btn is-danger-solid"
                          :disabled="busyPlanId === plan.id"
                          @click="handleDeletePlan(plan)"
                        >
                          {{ busyPlanId === plan.id ? '删除中…' : '确认删除' }}
                        </button>
                        <button
                          type="button"
                          class="plans-mini-btn"
                          @click="pendingDeleteId = null"
                        >
                          取消
                        </button>
                      </template>
                      <button
                        v-else
                        type="button"
                        class="plans-mini-btn is-danger"
                        :disabled="busyPlanId === plan.id"
                        @click="requestDeletePlan(plan.id)"
                      >
                        删除
                      </button>
                    </div>
                  </li>
                </ul>
              </div>

              <!-- 底部状态与分页栏 -->
              <footer class="archive-footer">
                <span class="archive-total-text">共 {{ total }} 个已归档方案</span>
                <div class="archive-pager">
                  <button
                    type="button"
                    class="plans-mini-btn"
                    :disabled="loadingList || offset === 0"
                    @click="stepPage(-1)"
                  >
                    上一页
                  </button>
                  <span class="pager-info">第 {{ currentPage }} / {{ totalPages }} 页</span>
                  <button
                    type="button"
                    class="plans-mini-btn"
                    :disabled="loadingList || offset + PAGE_SIZE >= total"
                    @click="stepPage(1)"
                  >
                    下一页
                  </button>
                </div>
              </footer>
            </section>
          </div>
        </div>
        </section>
      </div>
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
  background: radial-gradient(circle at 50% 35%, rgba(15, 23, 42, 0.34), rgba(15, 23, 42, 0.54));
  backdrop-filter: blur(10px) saturate(130%);
  -webkit-backdrop-filter: blur(10px) saturate(130%);
}

/* 外层玻璃拟态大圆角外框：透出底层地图微光 + 高光折射边 + 多层冷色弥散投影 */
.plans-glass-bezel {
  width: min(1180px, calc(100vw - 44px));
  height: min(806px, calc(100vh - 48px));
  padding: 10px;
  border-radius: 26px;
  border: 1px solid rgba(255, 255, 255, 0.72);
  background: linear-gradient(
    152deg,
    rgba(255, 255, 255, 0.56) 0%,
    rgba(221, 232, 246, 0.42) 48%,
    rgba(241, 246, 253, 0.54) 100%
  );
  backdrop-filter: blur(26px) saturate(185%);
  -webkit-backdrop-filter: blur(26px) saturate(185%);
  box-shadow:
    0 36px 84px -16px rgba(15, 23, 42, 0.36),
    0 14px 32px -10px rgba(30, 58, 138, 0.16),
    inset 0 1.5px 0 rgba(255, 255, 255, 0.92),
    inset 0 -1px 0 rgba(148, 163, 184, 0.28);
  display: flex;
  box-sizing: border-box;
}

.plans-studio-dialog {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  border-radius: 17px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: #e9eff7;
  box-shadow:
    0 2px 10px rgba(15, 23, 42, 0.08),
    inset 0 1px 0 rgba(255, 255, 255, 0.85);
  color: #0f172a;
  overflow: hidden;
}

/* ---- 顶部 58px 商用控制台栏（L1 柔雾栏） ---- */
.plans-studio-head {
  height: 58px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 0 20px;
  background: linear-gradient(180deg, rgba(248, 250, 253, 0.96) 0%, rgba(240, 245, 251, 0.94) 100%);
  border-bottom: 1px solid rgba(15, 23, 42, 0.09);
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.04);
  position: relative;
  z-index: 2;
}

.plans-head-left {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}

.plans-brand-mark {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, rgba(37, 99, 235, 0.16), rgba(37, 99, 235, 0.08));
  border: 1px solid rgba(37, 99, 235, 0.2);
  color: #1d4ed8;
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.12);
  flex-shrink: 0;
}

.plans-modal-title {
  margin: 0;
  font-size: 15px;
  font-weight: 660;
  letter-spacing: -0.01em;
  color: #0f172a;
  white-space: nowrap;
}

.plans-tab-switch {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 10px;
  background: rgba(148, 163, 184, 0.18);
  border: 1px solid rgba(15, 23, 42, 0.07);
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.06);
  gap: 3px;
}

.plans-tab-btn {
  height: 30px;
  padding: 0 13px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #475569;
  font-size: 12.5px;
  font-weight: 560;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: background-color 140ms ease, color 140ms ease, box-shadow 140ms ease;
}

.plans-tab-btn:hover {
  color: #0f172a;
}

.plans-tab-btn.is-active {
  background: #ffffff;
  color: #0f172a;
  font-weight: 620;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.1), 0 0 0 1px rgba(15, 23, 42, 0.04);
}

.plans-tab-count {
  padding: 0 6px;
  height: 18px;
  line-height: 18px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 620;
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
  font-variant-numeric: tabular-nums;
}

.plans-head-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.plans-region-pill {
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.85);
  border: 1px solid rgba(15, 23, 42, 0.1);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
  color: #334155;
  font-size: 12px;
  font-weight: 560;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.plans-region-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #10b981;
  box-shadow: 0 0 0 2.5px rgba(16, 185, 129, 0.22);
}

.plans-close-btn {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.82);
  color: #475569;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
}

.plans-close-btn:hover {
  background: #ffffff;
  color: #0f172a;
  border-color: rgba(15, 23, 42, 0.18);
}

/* ---- 选址方案库主工作区 ---- */
.plans-workspace {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.plans-banner {
  margin: 12px 20px 0;
  padding: 9px 13px;
  border-radius: 10px;
  font-size: 12.5px;
  line-height: 1.45;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.05);
}

.plans-banner.is-error {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #b91c1c;
}

.plans-banner.is-success {
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  color: #047857;
}

.plans-banner-close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.72;
}

.plans-banner-close:hover {
  opacity: 1;
}

.plans-split-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 336px minmax(0, 1fr);
}

/* ---- 左栏：L1 柔雾冷灰侧栏（与右侧凹槽画布、白色悬浮卡片形成清晰三层明度） ---- */
.plans-draft-column {
  padding: 18px 18px 18px 20px;
  background: linear-gradient(180deg, #f1f5fa 0%, #ecf1f8 100%);
  border-right: 1px solid rgba(15, 23, 42, 0.09);
  box-shadow: inset -1px 0 0 rgba(255, 255, 255, 0.65);
  display: flex;
  flex-direction: column;
  gap: 14px;
  overflow-y: auto;
}

.draft-panel-head {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.draft-eyebrow {
  font-size: 11px;
  font-weight: 620;
  color: #64748b;
  letter-spacing: 0.03em;
}

.draft-status-title {
  font-size: 15.5px;
  font-weight: 680;
  color: #0f172a;
}

.draft-tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.draft-pill {
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.78);
  border: 1px solid rgba(15, 23, 42, 0.08);
  color: #334155;
  font-size: 11.5px;
  font-weight: 560;
}

.draft-pill.is-region {
  background: rgba(15, 118, 110, 0.11);
  border-color: rgba(15, 118, 110, 0.2);
  color: #0f766e;
}

.draft-kpi-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
}

.draft-kpi-cell {
  padding: 10px 12px;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: rgba(255, 255, 255, 0.9);
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.04);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.draft-kpi-cell.is-accent {
  background: linear-gradient(145deg, rgba(239, 246, 255, 0.98) 0%, rgba(219, 234, 254, 0.65) 100%);
  border-color: rgba(37, 99, 235, 0.24);
  box-shadow: 0 3px 10px rgba(37, 99, 235, 0.1);
}

.draft-kpi-label {
  font-size: 11px;
  color: #64748b;
}

.draft-kpi-val {
  font-size: 16.5px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.draft-kpi-cell.is-accent .draft-kpi-val {
  color: #1d4ed8;
}

.draft-save-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.88);
  border: 1px solid rgba(15, 23, 42, 0.08);
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.045);
}

.draft-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  font-weight: 580;
  color: #334155;
}

.plans-input,
.plans-select,
.plans-textarea {
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  background: #ffffff;
  color: #0f172a;
  font-size: 12.5px;
  font-family: inherit;
  outline: none;
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.03);
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

.plans-input,
.plans-select {
  height: 34px;
  padding: 0 10px;
}

.plans-textarea {
  padding: 8px 10px;
  resize: vertical;
  min-height: 58px;
  line-height: 1.45;
}

.plans-input:focus,
.plans-select:focus,
.plans-textarea:focus {
  border-color: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
}

.plans-primary-btn {
  height: 36px;
  padding: 0 14px;
  border-radius: 9px;
  border: 1px solid rgba(29, 78, 216, 0.9);
  background: linear-gradient(180deg, #3b82f6 0%, #2563eb 100%);
  color: #ffffff;
  font-size: 13px;
  font-weight: 620;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 4px 12px -2px rgba(37, 99, 235, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.25);
  transition: transform 120ms ease, box-shadow 140ms ease, filter 140ms ease;
}

.plans-primary-btn:hover:not(:disabled) {
  filter: brightness(1.04);
  box-shadow: 0 6px 16px -2px rgba(37, 99, 235, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.3);
}

.plans-primary-btn:active:not(:disabled) {
  transform: translateY(1px);
}

.plans-primary-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.plans-primary-btn.is-full,
.plans-ghost-btn.is-full {
  width: 100%;
}

.draft-export-box {
  margin-top: auto;
  padding-top: 12px;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.draft-export-label {
  font-size: 11.5px;
  font-weight: 560;
  color: #64748b;
}

.draft-export-actions {
  display: flex;
  gap: 8px;
}

.draft-empty-card {
  flex: 1;
  padding: 20px 16px;
  border-radius: 12px;
  border: 1px dashed rgba(15, 23, 42, 0.18);
  background: rgba(255, 255, 255, 0.72);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 10px;
}

.draft-empty-icon {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
}

.draft-empty-card strong {
  font-size: 13.5px;
  color: #0f172a;
}

.draft-empty-card p {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: #64748b;
}

/* ---- 右栏：L0 冷雾石板灰凹槽画布（压低底色明度，让白色方案卡立刻立体浮起） ---- */
.plans-archive-column {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background-color: #e6ecf5;
  background-image:
    radial-gradient(rgba(15, 23, 42, 0.055) 1px, transparent 1px),
    linear-gradient(180deg, #e9eff7 0%, #e1e8f2 100%);
  background-size: 18px 18px, 100% 100%;
}

.archive-toolbar {
  padding: 13px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  background: rgba(244, 247, 252, 0.82);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid rgba(15, 23, 42, 0.08);
  flex-shrink: 0;
}

.archive-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.archive-search-wrap {
  flex: 1;
  min-width: 150px;
  display: flex;
}

.plans-input.is-search {
  width: 100%;
}

.archive-tools-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.plans-hidden-file {
  display: none;
}

.plans-ghost-btn {
  height: 34px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.13);
  background: rgba(255, 255, 255, 0.88);
  color: #334155;
  font-size: 12.5px;
  font-weight: 540;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  transition: border-color 140ms ease, color 140ms ease, background-color 140ms ease;
}

.plans-ghost-btn.is-flex {
  flex: 1;
}

.plans-ghost-btn:hover:not(:disabled) {
  border-color: rgba(37, 99, 235, 0.45);
  color: #1d4ed8;
  background: #ffffff;
}

.plans-ghost-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.archive-list-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px;
}

.archive-empty-state {
  height: 100%;
  min-height: 220px;
  padding: 28px 20px;
  border-radius: 14px;
  border: 1px dashed rgba(15, 23, 42, 0.18);
  background: rgba(255, 255, 255, 0.64);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  color: #64748b;
  font-size: 13px;
}

.archive-empty-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: #0f172a;
}

.archive-empty-desc {
  margin: 0 0 6px;
  font-size: 12.5px;
  color: #64748b;
  max-width: 400px;
  line-height: 1.5;
}

.plans-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

/* L2 悬浮方案卡片：高对比度浮于冷雾画布之上 */
.plan-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 14px 16px;
  border-radius: 13px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.96);
  box-shadow:
    0 1px 2px rgba(15, 23, 42, 0.05),
    0 8px 20px -10px rgba(15, 23, 42, 0.14);
  transition: transform 150ms ease, border-color 150ms ease, box-shadow 150ms ease;
}

.plan-card:hover {
  transform: translateY(-1px);
  border-color: rgba(37, 99, 235, 0.34);
  box-shadow:
    0 2px 4px rgba(15, 23, 42, 0.06),
    0 12px 26px -10px rgba(37, 99, 235, 0.18);
}

.plan-card.is-highlight {
  border-color: rgba(16, 185, 129, 0.6);
  box-shadow:
    0 0 0 2px rgba(16, 185, 129, 0.18),
    0 10px 22px -10px rgba(16, 185, 129, 0.25);
}

.plan-card-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.plan-card-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.plan-id {
  font-size: 11.5px;
  font-weight: 680;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
}

.plan-name {
  font-size: 13.5px;
  font-weight: 650;
  color: #0f172a;
}

.plan-badge {
  padding: 2px 7px;
  border-radius: 6px;
  background: #edf2f7;
  color: #475569;
  font-size: 11px;
  font-weight: 560;
}

.plan-badge.is-region {
  background: rgba(15, 118, 110, 0.11);
  color: #0f766e;
}

.plan-card-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 12px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.plan-kpi-strong {
  font-weight: 650;
  color: #047857;
}

.plan-dot {
  color: #cbd5e1;
}

.plan-time {
  color: #64748b;
}

.plan-candidates-line {
  font-size: 11.5px;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.plan-note-line {
  margin: 0;
  font-size: 12px;
  color: #475569;
}

.plan-edit-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
}

.plans-input.is-edit-note {
  flex: 1;
  height: 29px;
  font-size: 12px;
}

.plan-card-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.plans-mini-btn {
  height: 29px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: #f8fafc;
  color: #475569;
  font-size: 12px;
  font-weight: 540;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}

.plans-mini-btn:hover:not(:disabled),
.plans-mini-btn.is-active {
  border-color: rgba(37, 99, 235, 0.45);
  background: #ffffff;
  color: #1d4ed8;
}

.plans-mini-btn.is-primary {
  border-color: #1d4ed8;
  background: linear-gradient(180deg, #3b82f6 0%, #2563eb 100%);
  color: #ffffff;
  font-weight: 600;
  box-shadow: 0 3px 9px -2px rgba(37, 99, 235, 0.42);
}

.plans-mini-btn.is-primary:hover:not(:disabled) {
  filter: brightness(1.05);
  color: #ffffff;
}

.plans-mini-btn.is-danger:hover:not(:disabled) {
  border-color: #dc2626;
  background: #fef2f2;
  color: #dc2626;
}

.plans-mini-btn.is-danger-solid {
  border-color: #dc2626;
  background: #dc2626;
  color: #ffffff;
}

.plans-mini-btn.is-danger-solid:hover:not(:disabled) {
  background: #b91c1c;
  color: #ffffff;
}

.plans-mini-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

/* 导出下拉菜单 */
.plan-export-wrap {
  position: relative;
}

.plan-export-menu {
  position: absolute;
  top: calc(100% + 5px);
  right: 0;
  z-index: 30;
  min-width: 178px;
  padding: 5px;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(14px);
  box-shadow: 0 16px 34px -8px rgba(15, 23, 42, 0.22);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.plan-export-menu.is-up {
  top: auto;
  bottom: calc(100% + 5px);
}

.plan-menu-item {
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #1e293b;
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  cursor: pointer;
  text-align: left;
}

.plan-menu-item small {
  font-size: 10.5px;
  font-weight: 600;
  color: #64748b;
}

.plan-menu-item:hover {
  background: #eff6ff;
  color: #1d4ed8;
}

.plan-menu-divider {
  height: 1px;
  margin: 3px 6px;
  background: rgba(15, 23, 42, 0.08);
}

/* 底部状态与分页（L1 柔雾底栏） */
.archive-footer {
  height: 52px;
  flex-shrink: 0;
  padding: 0 20px;
  background: rgba(244, 247, 252, 0.92);
  border-top: 1px solid rgba(15, 23, 42, 0.08);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.archive-total-text,
.pager-info {
  font-size: 12px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.archive-pager {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* ---- 暗黑主题适配（通过 props.darkTheme 挂载 .plans-modal-backdrop.is-dark，100% 可靠） ---- */
.plans-modal-backdrop.is-dark {
  background: radial-gradient(circle at 50% 35%, rgba(2, 6, 23, 0.52), rgba(2, 6, 23, 0.74));
}

.plans-modal-backdrop.is-dark .plans-glass-bezel {
  border-color: rgba(148, 163, 184, 0.3);
  background: linear-gradient(
    152deg,
    rgba(30, 41, 59, 0.66) 0%,
    rgba(15, 23, 42, 0.52) 55%,
    rgba(30, 41, 59, 0.6) 100%
  );
  box-shadow:
    0 36px 84px -16px rgba(0, 0, 0, 0.72),
    0 14px 32px -10px rgba(2, 6, 23, 0.6),
    inset 0 1.5px 0 rgba(255, 255, 255, 0.16),
    inset 0 0 0 1px rgba(148, 163, 184, 0.14);
}

.plans-modal-backdrop.is-dark .plans-studio-dialog {
  background: #0b1220;
  border-color: rgba(148, 163, 184, 0.2);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  color: #e2e8f0;
}

.plans-modal-backdrop.is-dark .plans-studio-head {
  background: linear-gradient(180deg, #141f35 0%, #10192b 100%);
  border-color: rgba(148, 163, 184, 0.14);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.32);
}

.plans-modal-backdrop.is-dark .plans-brand-mark {
  background: linear-gradient(135deg, rgba(59, 130, 246, 0.24), rgba(37, 99, 235, 0.12));
  border-color: rgba(96, 165, 250, 0.32);
  color: #93c5fd;
}

.plans-modal-backdrop.is-dark .plans-draft-column {
  background: linear-gradient(180deg, #111b2e 0%, #0e1626 100%);
  border-color: rgba(148, 163, 184, 0.14);
  box-shadow: none;
}

.plans-modal-backdrop.is-dark .archive-toolbar,
.plans-modal-backdrop.is-dark .archive-footer {
  background: rgba(16, 25, 43, 0.9);
  border-color: rgba(148, 163, 184, 0.14);
}

.plans-modal-backdrop.is-dark .plans-archive-column {
  background-color: #0b1220;
  background-image:
    radial-gradient(rgba(148, 163, 184, 0.09) 1px, transparent 1px),
    linear-gradient(180deg, #0c1424 0%, #09101d 100%);
}

.plans-modal-backdrop.is-dark .plans-banner.is-error {
  background: rgba(220, 38, 38, 0.16);
  border-color: rgba(248, 113, 113, 0.34);
  color: #fecaca;
}

.plans-modal-backdrop.is-dark .plans-banner.is-success {
  background: rgba(16, 185, 129, 0.16);
  border-color: rgba(52, 211, 153, 0.34);
  color: #a7f3d0;
}

.plans-modal-backdrop.is-dark .plans-modal-title,
.plans-modal-backdrop.is-dark .draft-status-title,
.plans-modal-backdrop.is-dark .draft-kpi-val,
.plans-modal-backdrop.is-dark .plan-name,
.plans-modal-backdrop.is-dark .archive-empty-title,
.plans-modal-backdrop.is-dark .draft-empty-card strong {
  color: #f8fafc;
}

.plans-modal-backdrop.is-dark .plans-tab-switch {
  background: rgba(2, 6, 23, 0.45);
  border-color: rgba(148, 163, 184, 0.14);
}

.plans-modal-backdrop.is-dark .plans-region-pill,
.plans-modal-backdrop.is-dark .draft-pill,
.plans-modal-backdrop.is-dark .plan-badge {
  background: rgba(255, 255, 255, 0.07);
  border-color: rgba(148, 163, 184, 0.16);
  color: #cbd5e1;
}

.plans-modal-backdrop.is-dark .draft-pill.is-region,
.plans-modal-backdrop.is-dark .plan-badge.is-region {
  background: rgba(20, 184, 166, 0.16);
  border-color: rgba(45, 212, 191, 0.25);
  color: #5eead4;
}

.plans-modal-backdrop.is-dark .plan-id {
  color: #60a5fa;
}

.plans-modal-backdrop.is-dark .plan-kpi-strong {
  color: #34d399;
}

.plans-modal-backdrop.is-dark .plans-tab-btn {
  color: #94a3b8;
}

.plans-modal-backdrop.is-dark .plans-tab-btn:hover {
  color: #e2e8f0;
}

.plans-modal-backdrop.is-dark .plans-tab-btn.is-active {
  background: #2563eb;
  color: #ffffff;
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.4);
}

.plans-modal-backdrop.is-dark .plans-tab-btn.is-active .plans-tab-count {
  background: rgba(255, 255, 255, 0.22);
  color: #ffffff;
}

.plans-modal-backdrop.is-dark .draft-kpi-cell,
.plans-modal-backdrop.is-dark .draft-save-form,
.plans-modal-backdrop.is-dark .draft-empty-card,
.plans-modal-backdrop.is-dark .plan-card,
.plans-modal-backdrop.is-dark .archive-empty-state,
.plans-modal-backdrop.is-dark .plan-export-menu {
  background: #172236;
  border-color: rgba(148, 163, 184, 0.16);
  box-shadow: 0 8px 22px -10px rgba(0, 0, 0, 0.55);
}

.plans-modal-backdrop.is-dark .plan-card:hover {
  border-color: rgba(96, 165, 250, 0.42);
  box-shadow: 0 12px 26px -10px rgba(0, 0, 0, 0.65);
}

.plans-modal-backdrop.is-dark .draft-kpi-cell.is-accent {
  background: linear-gradient(145deg, rgba(37, 99, 235, 0.24), rgba(30, 58, 138, 0.18));
  border-color: rgba(96, 165, 250, 0.34);
}

.plans-modal-backdrop.is-dark .draft-kpi-cell.is-accent .draft-kpi-val {
  color: #93c5fd;
}

.plans-modal-backdrop.is-dark .plans-input,
.plans-modal-backdrop.is-dark .plans-select,
.plans-modal-backdrop.is-dark .plans-textarea,
.plans-modal-backdrop.is-dark .plans-ghost-btn,
.plans-modal-backdrop.is-dark .plans-mini-btn,
.plans-modal-backdrop.is-dark .plans-close-btn {
  background: #0f172a;
  border-color: rgba(148, 163, 184, 0.24);
  color: #e2e8f0;
}

.plans-modal-backdrop.is-dark .plans-ghost-btn:hover:not(:disabled),
.plans-modal-backdrop.is-dark .plans-mini-btn:hover:not(:disabled),
.plans-modal-backdrop.is-dark .plans-close-btn:hover {
  border-color: rgba(96, 165, 250, 0.5);
  background: #1e293b;
  color: #93c5fd;
}

.plans-modal-backdrop.is-dark .plans-mini-btn.is-primary {
  border-color: #2563eb;
  background: linear-gradient(180deg, #3b82f6 0%, #2563eb 100%);
  color: #ffffff;
}

.plans-modal-backdrop.is-dark .plans-mini-btn.is-danger:hover:not(:disabled) {
  border-color: #f87171;
  background: rgba(220, 38, 38, 0.18);
  color: #fca5a5;
}

.plans-modal-backdrop.is-dark .plan-menu-item {
  color: #e2e8f0;
}

.plans-modal-backdrop.is-dark .plan-menu-item:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #93c5fd;
}

.plans-modal-backdrop.is-dark .plan-menu-divider,
.plans-modal-backdrop.is-dark .draft-export-box {
  border-color: rgba(148, 163, 184, 0.14);
  background-color: transparent;
}

.plans-modal-backdrop.is-dark .plan-menu-divider {
  background: rgba(148, 163, 184, 0.14);
}

.plans-modal-backdrop.is-dark .draft-field,
.plans-modal-backdrop.is-dark .plan-card-metrics,
.plans-modal-backdrop.is-dark .plan-note-line {
  color: #cbd5e1;
}

.plans-modal-backdrop.is-dark .draft-eyebrow,
.plans-modal-backdrop.is-dark .draft-kpi-label,
.plans-modal-backdrop.is-dark .draft-export-label,
.plans-modal-backdrop.is-dark .plan-candidates-line,
.plans-modal-backdrop.is-dark .plan-time,
.plans-modal-backdrop.is-dark .archive-total-text,
.plans-modal-backdrop.is-dark .pager-info,
.plans-modal-backdrop.is-dark .draft-empty-card p,
.plans-modal-backdrop.is-dark .archive-empty-desc {
  color: #94a3b8;
}
</style>
