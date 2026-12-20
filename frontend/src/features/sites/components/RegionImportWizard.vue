<script setup>
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  aiExtractRegionMeta,
  aiParseSimulationRequirement,
  buildIntakeDraft,
  collectDraftOfficialGis,
  createIntakeDraft,
  deleteIntakeDraft,
  fetchIntakeDraft,
  fetchIntakeDrafts,
  fetchManagedRegionsForReplace,
  fetchSourceProfile,
  getIntakeTemplateUrl,
  prepareReplaceRegionDraft,
  saveDraftRegionMeta,
  saveSourceProfile,
  simulateDraftItem,
  skipDraftItem,
  uploadDraftItem,
  validateIntakeDraft,
} from '../api/regionIntakeApi.js'

const RegionBoundaryDrawModal = defineAsyncComponent(() => import('./RegionBoundaryDrawModal.vue'))

const props = defineProps({
  darkTheme: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits(['region-imported'])

// ---- 三步引导流程状态（1 选择地区 → 2 准备资料 → 3 体检与上线） ----
const currentStep = ref(1)
const optionalAccordionOpen = ref(false)
const highlightedItemKey = ref('')
let highlightTimer = null

// ---- 顶层草稿与地区输入 ----
const regionQueryInput = ref('')
const drafts = ref([])
const activeDraft = ref(null)
const loadingInitial = ref(false)
const creatingDraft = ref(false)
const busyItemKey = ref('')
const validating = ref(false)
const collectingGis = ref(false)
const collectSteps = ref([])
const boundaryDrawOpen = ref(false)
const building = ref(false)
const syncPostgisOnBuild = ref(false)
const errorMessage = ref('')
const successMessage = ref('')
const pendingDeleteDraftId = ref('')

// ---- 官方渠道与自定义网站设置抽屉 & 已有地区渐进替换 ----
const sourceDrawerOpen = ref(false)
const managedRegions = ref([])
const loadingManagedRegions = ref(false)
const preparingReplaceId = ref('')
const sourceProfile = ref(null)

// ---- 闭环 C：AI 官网抽取 & 自然语言模拟解析 ----
const aiExtractOpen = ref(false)
const aiExtractUrlsText = ref('')
const aiExtracting = ref(false)
const indicatorLabels = {
  ev_total_vehicles: '新能源汽车保有量（辆）',
  base_land_price_per_m2: '基准地价（元/平方米）',
  electricity_price_yuan_kwh: '电价（元/千瓦时）',
  service_fee_yuan_kwh: '服务费（元/千瓦时）',
}
const aiExtractResult = ref(null)
let extractController = null
let parseController = null
const nlSimPrompt = ref('')
const nlParsing = ref(false)
const nlParseExplanation = ref('')
const savingProfile = ref(false)
const newDomainText = ref('')
const newCustomName = ref('')
const newCustomUrl = ref('')
const newCustomCategory = ref('region_meta')
const newCustomNotes = ref('')

// ---- 行内编辑/模拟抽屉状态 ----
const expandedEditorKey = ref('') // 'region_meta' | ''
const expandedSimKey = ref('') // 'region_meta' | 'pois' | 'stations' | 'substations' | ''

const metaForm = ref({
  region_id: '',
  name: '',
  city: '',
  district: '',
  ev_total_vehicles: '',
  base_land_price_per_m2: '',
  electricity_price_yuan_kwh: '',
  service_fee_yuan_kwh: '',
  source_urls: '',
})

const simForm = ref({
  region_meta: {
    mode: 'city_ratio',
    city_ev_total: 120000,
    district_share_ratio: 0.12,
    estimated_population_wan: 25,
    ev_per_1000_residents: 38,
    base_land_price_per_m2: 1800,
    electricity_price_yuan_kwh: 0.68,
    service_fee_yuan_kwh: 0.42,
    user_requirement: '',
  },
  pois: {
    profile: 'balanced',
    count: 160,
    user_requirement: '',
  },
  stations: {
    mode: 'generate_from_scratch',
    strategy: 'road_arterial',
    tier: 'baseline',
    station_count: 12,
    dc_guns_avg: 10,
    ac_guns_avg: 4,
    user_requirement: '',
  },
  substations: {
    count: 3,
    user_requirement: '',
  },
})

const fileInputRef = ref(null)
const pendingUploadItemKey = ref('')
let initController = null

// 快捷示例地区芯片（降低新用户起步门槛）
const QUICK_REGION_EXAMPLES = ['洛阳市洛龙区', '郑州经开区', '郑州市中原区', '开封市龙亭区']

// 按真实 GIS 依赖顺序排列 5 项必填：先定范围 → 再采路网/POI/充电站 → 最后补元信息
const REQUIRED_ORDER = ['boundary', 'roads', 'pois', 'stations', 'region_meta']

const CATEGORY_OPTIONS = [
  { key: 'region_meta', label: '研究区元信息（EV/电价/地价）' },
  { key: 'boundary', label: '行政边界' },
  { key: 'roads', label: '有向路网' },
  { key: 'pois', label: '五类 POI' },
  { key: 'stations', label: '既有充电站' },
  { key: 'buildings', label: '建筑轮廓' },
  { key: 'water', label: '河湖水系' },
  { key: 'siting_context', label: '安全红线' },
  { key: 'substations', label: '变电站' },
]

const STATUS_META = {
  ready: { label: '已就绪', tone: 'is-ready' },
  simulated: { label: '规则模拟', tone: 'is-sim' },
  partial: { label: '部分缺失', tone: 'is-partial' },
  missing: { label: '待补充', tone: 'is-missing' },
  skipped: { label: '已跳过', tone: 'is-skipped' },
}

const requiredItems = computed(() => {
  const list = (activeDraft.value?.items_list || []).filter(item => item.required)
  return [...list].sort((a, b) => {
    const idxA = REQUIRED_ORDER.indexOf(a.key)
    const idxB = REQUIRED_ORDER.indexOf(b.key)
    const rankA = idxA === -1 ? 99 : idxA
    const rankB = idxB === -1 ? 99 : idxB
    return rankA - rankB
  })
})

const optionalItems = computed(() => (activeDraft.value?.items_list || []).filter(item => !item.required))

const missingRequiredItems = computed(() => (
  requiredItems.value.filter(item => item.status !== 'ready' && item.status !== 'simulated' && item.status !== 'partial')
))

const boundaryReady = computed(() => {
  const st = activeDraft.value?.items?.boundary?.status
  return st === 'ready' || st === 'simulated'
})

const requiredProgressPct = computed(() => {
  const totalReq = activeDraft.value?.total_required_count || 5
  const readyReq = activeDraft.value?.ready_required_count || 0
  return Math.min(100, Math.round((readyReq / Math.max(1, totalReq)) * 100))
})

const optionalReadyCount = computed(() => (
  optionalItems.value.filter(item => item.status === 'ready' || item.status === 'simulated').length
))

const provenanceStats = computed(() => {
  const all = activeDraft.value?.items_list || []
  let realCount = 0
  let simCount = 0
  let skippedCount = 0
  let missingCount = 0
  for (const item of all) {
    if (item.status === 'ready' || item.status === 'partial') realCount += 1
    else if (item.status === 'simulated') simCount += 1
    else if (item.status === 'skipped') skippedCount += 1
    else missingCount += 1
  }
  return { realCount, simCount, skippedCount, missingCount }
})

const enabledChannelCount = computed(() => (
  (sourceProfile.value?.channels || []).filter(ch => ch.enabled).length
))

// 第 2 步智能下一步引导卡（每次只推 1 个当前最核心动作）
const nextActionGuide = computed(() => {
  if (!activeDraft.value) return null
  if (!boundaryReady.value) {
    return {
      tone: 'is-info',
      badge: '建议优先完成',
      title: '先锁定研究区行政边界',
      desc: '有了准确边界后，系统才能自动按范围拉取路网、五类 POI 与既有充电站。建议直接点击右侧「一键官方采集」，或在地图上手绘范围。',
      actionType: 'collect',
    }
  }
  if (missingRequiredItems.value.length > 0) {
    const names = missingRequiredItems.value.map(i => i.label).join('、')
    return {
      tone: 'is-warn',
      badge: `还差 ${missingRequiredItems.value.length} 项必填`,
      title: `待补充：${names}`,
      desc: '可以点右侧尝试自动补采官方空间数据；无法自动获取的项支持手动上传，或点击卡片中的「按要求模拟」透明补齐。',
      actionType: 'collect-missing',
    }
  }
  return {
    tone: 'is-ready',
    badge: '全部必填已就绪',
    title: '5 项必填资料已齐备，可以进入体检与上线',
    desc: '4 项可选增强图层缺失时会自动降级，无需阻塞构建。点击右侧进入第 3 步执行体检并一键注册研究区。',
    actionType: 'goto-step3',
  }
})

// 底部粘性栏左侧一句话摘要
const footerSummaryText = computed(() => {
  if (currentStep.value === 1) {
    return activeDraft.value
      ? `当前已选草稿「${activeDraft.value.name}」（必填 ${activeDraft.value.ready_required_count}/${activeDraft.value.total_required_count}）`
      : '输入目标地区创建清单，或从下方草稿 / 已有地区继续'
  }
  if (!activeDraft.value) return '请先选择或新建一个地区草稿'
  if (currentStep.value === 2) {
    if (missingRequiredItems.value.length > 0) {
      return `还差 ${missingRequiredItems.value.length} 项必填：${missingRequiredItems.value.map(i => i.label).join('、')}`
    }
    return `5 项必填全部就绪${activeDraft.value.is_simulated ? '（含透明规则模拟项）' : '（全实测/手填）'}`
  }
  if (activeDraft.value.build_result?.ok) {
    return `「${activeDraft.value.name}」已构建完成，点击右侧即可立即切换体验`
  }
  if (!activeDraft.value.can_build) {
    return '尚有必填资料未满足，请先返回第 2 步补齐后再构建'
  }
  return '建议先运行深度体检确认空间尺度与坐标，再点击一键构建注册'
})

function clearNotices() {
  errorMessage.value = ''
  successMessage.value = ''
}

function isItemDone(status) {
  return status === 'ready' || status === 'simulated' || status === 'partial'
}

function syncMetaFormFromDraft(draft) {
  if (!draft) return
  const vals = draft.region_meta_values || {}
  const item = draft.items?.region_meta || {}
  metaForm.value = {
    region_id: draft.region_id || '',
    name: draft.name || '',
    city: draft.city || '',
    district: draft.district || '',
    ev_total_vehicles: vals.ev_total_vehicles ?? '',
    base_land_price_per_m2: vals.base_land_price_per_m2 ?? '',
    electricity_price_yuan_kwh: vals.electricity_price_yuan_kwh ?? '',
    service_fee_yuan_kwh: vals.service_fee_yuan_kwh ?? '',
    source_urls: (item.source_urls || []).join('\n'),
  }
}

function resetDraftTransientUi() {
  extractController?.abort()
  parseController?.abort()
  aiExtracting.value = false
  nlParsing.value = false
  expandedEditorKey.value = ''
  expandedSimKey.value = ''
  aiExtractOpen.value = false
  aiExtractResult.value = null
  aiExtractUrlsText.value = ''
  collectSteps.value = []
  nlSimPrompt.value = ''
  nlParseExplanation.value = ''
  pendingDeleteDraftId.value = ''
}

function goToStep(step) {
  if (step > 1 && !activeDraft.value) {
    errorMessage.value = '请先新建或选择一个地区导入草稿'
    return
  }
  clearNotices()
  currentStep.value = step
}

// 从右侧检查清单或体检报错处点击任意项：直达第 2 步并滚动高亮该资料卡
async function jumpToItem(itemKey) {
  if (!activeDraft.value) return
  const isOptional = optionalItems.value.some(i => i.key === itemKey)
  currentStep.value = 2
  if (isOptional) {
    optionalAccordionOpen.value = true
  }
  await nextTick()
  const el = document.getElementById(`riw-card-${itemKey}`)
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  highlightedItemKey.value = itemKey
  if (highlightTimer) clearTimeout(highlightTimer)
  highlightTimer = setTimeout(() => {
    highlightedItemKey.value = ''
    highlightTimer = null
  }, 1600)
}

async function loadInitialState() {
  initController?.abort()
  const controller = new AbortController()
  initController = controller
  loadingInitial.value = true
  loadingManagedRegions.value = true
  clearNotices()

  try {
    const [profileRes, draftsRes, managedRes] = await Promise.all([
      fetchSourceProfile({ signal: controller.signal }),
      fetchIntakeDrafts({ signal: controller.signal }),
      fetchManagedRegionsForReplace({ signal: controller.signal }).catch(() => ({ regions: [] })),
    ])
    if (controller.signal.aborted) return
    sourceProfile.value = profileRes
    drafts.value = Array.isArray(draftsRes?.drafts) ? draftsRes.drafts : []
    managedRegions.value = Array.isArray(managedRes?.regions) ? managedRes.regions : []
    if (!activeDraft.value && drafts.value.length > 0) {
      activeDraft.value = drafts.value[0]
      syncMetaFormFromDraft(activeDraft.value)
    }
  } catch (err) {
    if (err?.name === 'AbortError') return
    errorMessage.value = err?.message || '加载地区导入配置失败'
  } finally {
    if (initController === controller) {
      loadingInitial.value = false
      loadingManagedRegions.value = false
    }
  }
}

async function handleCreateDraft() {
  const query = regionQueryInput.value.trim()
  if (!query) {
    errorMessage.value = '请先输入目标地区名称，例如：洛阳市洛龙区'
    return
  }
  creatingDraft.value = true
  clearNotices()
  try {
    const created = await createIntakeDraft({ region_query: query })
    activeDraft.value = created
    syncMetaFormFromDraft(created)
    drafts.value = [created, ...drafts.value.filter(d => d.draft_id !== created.draft_id)]
    regionQueryInput.value = ''
    resetDraftTransientUi()
    currentStep.value = 2
    successMessage.value = `已创建「${created.name}」资料清单（ID：${created.region_id}），请按下方引导完成 5 项必填资料。`
  } catch (err) {
    errorMessage.value = err?.message || '创建导入草稿失败'
  } finally {
    creatingDraft.value = false
  }
}

async function handleSelectDraft(draftId, enterStep2 = true) {
  if (!draftId) return
  clearNotices()
  try {
    const detail = await fetchIntakeDraft(draftId)
    activeDraft.value = detail
    syncMetaFormFromDraft(detail)
    resetDraftTransientUi()
    if (enterStep2) {
      currentStep.value = 2
    }
  } catch (err) {
    errorMessage.value = err?.message || '读取草稿失败'
  }
}

async function handleDeleteDraft(draft) {
  if (!draft) return
  clearNotices()
  pendingDeleteDraftId.value = ''
  try {
    await deleteIntakeDraft(draft.draft_id)
    drafts.value = drafts.value.filter(d => d.draft_id !== draft.draft_id)
    if (activeDraft.value?.draft_id === draft.draft_id) {
      activeDraft.value = drafts.value[0] || null
      if (activeDraft.value) {
        syncMetaFormFromDraft(activeDraft.value)
      } else {
        currentStep.value = 1
      }
      resetDraftTransientUi()
    }
    successMessage.value = `已删除草稿「${draft.name}」（已上线研究区不受影响）`
  } catch (err) {
    errorMessage.value = err?.message || '删除草稿失败'
  }
}

function updateActiveDraftInList(updated) {
  activeDraft.value = updated
  syncMetaFormFromDraft(updated)
  drafts.value = [updated, ...drafts.value.filter(d => d.draft_id !== updated.draft_id)]
}

function toOptionalNumber(raw) {
  if (raw === '' || raw === null || raw === undefined) return null
  const num = Number(raw)
  if (!Number.isFinite(num)) throw new Error('请输入有效数字')
  return num
}

async function handleSaveMetaForm() {
  if (!activeDraft.value) return
  busyItemKey.value = 'region_meta'
  clearNotices()
  try {
    const updated = await saveDraftRegionMeta(activeDraft.value.draft_id, {
      region_id: metaForm.value.region_id || undefined,
      name: metaForm.value.name || undefined,
      city: metaForm.value.city || undefined,
      district: metaForm.value.district || undefined,
      ev_total_vehicles: toOptionalNumber(metaForm.value.ev_total_vehicles),
      base_land_price_per_m2: toOptionalNumber(metaForm.value.base_land_price_per_m2),
      electricity_price_yuan_kwh: toOptionalNumber(metaForm.value.electricity_price_yuan_kwh),
      service_fee_yuan_kwh: toOptionalNumber(metaForm.value.service_fee_yuan_kwh),
      source_urls: metaForm.value.source_urls.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
      evidence_id: metaForm.value.evidence_id,
    })
    updateActiveDraftInList(updated)
    expandedEditorKey.value = ''
    successMessage.value = '已保存研究区元信息（region.json）'
  } catch (err) {
    errorMessage.value = err?.message || '保存研究区元信息失败'
  } finally {
    busyItemKey.value = ''
  }
}

function triggerItemFileUpload(itemKey) {
  pendingUploadItemKey.value = itemKey
  if (fileInputRef.value) {
    fileInputRef.value.value = ''
    fileInputRef.value.click()
  }
}

async function handleFileSelected(event) {
  const file = event?.target?.files?.[0]
  const itemKey = pendingUploadItemKey.value
  if (!file || !itemKey || !activeDraft.value) return

  busyItemKey.value = itemKey
  clearNotices()
  try {
    const content = await file.text()
    const updated = await uploadDraftItem(activeDraft.value.draft_id, itemKey, {
      filename: file.name,
      content,
    })
    updateActiveDraftInList(updated)
    successMessage.value = `已上传并校验 ${file.name}`
  } catch (err) {
    errorMessage.value = err?.message || '上传文件失败'
  } finally {
    busyItemKey.value = ''
    pendingUploadItemKey.value = ''
  }
}

function toggleSimPanel(itemKey) {
  expandedEditorKey.value = ''
  aiExtractOpen.value = false
  nlSimPrompt.value = ''
  nlParseExplanation.value = ''
  if (expandedSimKey.value === itemKey) {
    expandedSimKey.value = ''
    return
  }
  if (itemKey === 'stations' && activeDraft.value?.items?.stations?.status === 'partial') {
    simForm.value.stations.mode = 'fill_missing_fields'
  }
  expandedSimKey.value = itemKey
}

async function handleRunSimulate(itemKey) {
  if (!activeDraft.value) return
  busyItemKey.value = itemKey
  clearNotices()
  try {
    const params = { ...simForm.value[itemKey] }
    for (const key of Object.keys(params)) {
      if (params[key] === '') delete params[key]
    }
    const updated = await simulateDraftItem(activeDraft.value.draft_id, itemKey, params)
    updateActiveDraftInList(updated)
    expandedSimKey.value = ''
    successMessage.value = '已按规则生成模拟资料，并透明标注 is_simulated = true'
  } catch (err) {
    errorMessage.value = err?.message || '模拟生成失败'
  } finally {
    busyItemKey.value = ''
  }
}

async function handleSkipOptional(itemKey) {
  if (!activeDraft.value) return
  busyItemKey.value = itemKey
  clearNotices()
  try {
    const updated = await skipDraftItem(activeDraft.value.draft_id, itemKey)
    updateActiveDraftInList(updated)
    successMessage.value = '已将该可选层标记为跳过降级'
  } catch (err) {
    errorMessage.value = err?.message || '跳过失败'
  } finally {
    busyItemKey.value = ''
  }
}

async function handleValidateDraft() {
  if (!activeDraft.value) return
  validating.value = true
  clearNotices()
  try {
    const res = await validateIntakeDraft(activeDraft.value.draft_id)
    if (res?.draft) updateActiveDraftInList(res.draft)
    if (res?.ok) {
      successMessage.value = '导入前深度体检通过，可以点击「一键构建并注册新地区」'
    } else {
      const firstErr = res?.report?.errors?.[0]
      errorMessage.value = firstErr ? `体检未通过：${firstErr}` : '体检未通过，请查看下方报告明细'
    }
  } catch (err) {
    errorMessage.value = err?.message || '执行体检失败'
  } finally {
    validating.value = false
  }
}

async function handleCollectOfficialGis(targetItems = null, overwrite = false) {
  if (!activeDraft.value) return
  collectingGis.value = true
  if (Array.isArray(targetItems) && targetItems.length === 1) {
    busyItemKey.value = targetItems[0]
  }
  clearNotices()
  try {
    const res = await collectDraftOfficialGis(activeDraft.value.draft_id, {
      items: targetItems,
      overwrite,
    })
    collectSteps.value = Array.isArray(res?.steps) ? res.steps : []
    if (res?.draft) updateActiveDraftInList(res.draft)
    const okCount = collectSteps.value.filter(s => s.ok && !s.skipped).length
    const failCount = collectSteps.value.filter(s => !s.ok).length
    if (okCount > 0 && failCount === 0) {
      successMessage.value = `官方通道自动采集完成：成功获取 ${okCount} 项空间资料。`
    } else if (okCount > 0) {
      successMessage.value = `官方通道已获取 ${okCount} 项资料，另有 ${failCount} 项未命中（可手动上传或按要求模拟）。`
    } else {
      errorMessage.value = collectSteps.value[0]?.message || '官方通道未命中新资料，请查看采集回执或手动上传'
    }
  } catch (err) {
    errorMessage.value = err?.message || '官方通道采集失败'
  } finally {
    collectingGis.value = false
    busyItemKey.value = ''
  }
}

async function handleBoundaryDrawnConfirm({ filename, content }) {
  boundaryDrawOpen.value = false
  if (!activeDraft.value || !content) return
  busyItemKey.value = 'boundary'
  clearNotices()
  try {
    const updated = await uploadDraftItem(activeDraft.value.draft_id, 'boundary', { filename, content })
    updateActiveDraftInList(updated)
    successMessage.value = '已保存地图手绘研究区边界（WGS84），现在可点击「补采剩余官方资料」拉取路网、POI 与充电站。'
  } catch (err) {
    errorMessage.value = err?.message || '保存手绘边界失败'
  } finally {
    busyItemKey.value = ''
  }
}

async function handlePrepareReplaceRegion(regionId) {
  preparingReplaceId.value = regionId
  clearNotices()
  try {
    const draft = await prepareReplaceRegionDraft(regionId)
    updateActiveDraftInList(draft)
    resetDraftTransientUi()
    currentStep.value = 2
    successMessage.value = `已载入「${draft.name}」替换草稿，上传单个真实文件覆盖模拟项后即可原地重算 ETL。`
  } catch (err) {
    errorMessage.value = err?.message || '派生替换草稿失败'
  } finally {
    preparingReplaceId.value = ''
  }
}

function toggleAiExtractPanel() {
  expandedEditorKey.value = ''
  expandedSimKey.value = ''
  aiExtractOpen.value = !aiExtractOpen.value
  if (aiExtractOpen.value && !aiExtractUrlsText.value.trim() && sourceProfile.value?.custom_sources?.length) {
    const presetUrls = sourceProfile.value.custom_sources
      .filter(s => s.enabled && s.category === 'region_meta' && s.url)
      .map(s => s.url)
    if (presetUrls.length) {
      aiExtractUrlsText.value = presetUrls.join('\n')
    }
  }
}

async function handleRunAiExtractMeta() {
  if (!activeDraft.value) return
  const urls = aiExtractUrlsText.value
    .split(/\r?\n/)
    .map(u => u.trim())
    .filter(Boolean)
  extractController?.abort()
  const controller = new AbortController()
  extractController = controller
  aiExtracting.value = true
  aiExtractResult.value = null
  clearNotices()
  try {
    const result = await aiExtractRegionMeta(activeDraft.value.draft_id, { urls, signal: controller.signal })
    if (controller.signal.aborted) return
    aiExtractResult.value = result
    if (aiExtractResult.value?.ok) {
      successMessage.value = aiExtractResult.value.notice || '已完成官方指标抽取，请核对原文出处后采纳'
    } else {
      errorMessage.value = aiExtractResult.value?.notice || '未抽取到明确数值'
    }
  } catch (err) {
    if (!controller.signal.aborted) errorMessage.value = err?.message || '官网抽取失败'
  } finally {
    if (controller === extractController) aiExtracting.value = false
  }
}

async function handleAdoptAiExtractedMeta() {
  if (!activeDraft.value || !aiExtractResult.value?.extracted) return
  const ext = aiExtractResult.value.extracted
  const urls = (aiExtractResult.value.evidence || []).map(ev => ev.source_url)
  metaForm.value = {
    ...metaForm.value,
    ev_total_vehicles: ext.ev_total_vehicles ?? metaForm.value.ev_total_vehicles,
    base_land_price_per_m2: ext.base_land_price_per_m2 ?? metaForm.value.base_land_price_per_m2,
    electricity_price_yuan_kwh: ext.electricity_price_yuan_kwh ?? metaForm.value.electricity_price_yuan_kwh,
    service_fee_yuan_kwh: ext.service_fee_yuan_kwh ?? metaForm.value.service_fee_yuan_kwh,
    source_urls: [...new Set(urls)].join('\n'),
    evidence_id: aiExtractResult.value.evidence_id,
  }
  aiExtractOpen.value = false
  if (metaForm.value.ev_total_vehicles !== '') {
    await handleSaveMetaForm()
  } else {
    expandedEditorKey.value = 'region_meta'
    successMessage.value = '已将抽取到的地价/电价回填至表单，请补填 EV 保有量后保存。'
  }
}

async function handleAiParseSimRequirement(itemKey) {
  if (!activeDraft.value) return
  const text = nlSimPrompt.value.trim()
  if (!text) {
    errorMessage.value = '请先用自然语言输入您的模拟要求'
    return
  }
  parseController?.abort()
  const controller = new AbortController()
  parseController = controller
  nlParsing.value = true
  nlParseExplanation.value = ''
  clearNotices()
  try {
    const res = await aiParseSimulationRequirement(activeDraft.value.draft_id, itemKey, text, { signal: controller.signal })
    if (controller.signal.aborted) return
    if (res?.params && simForm.value[itemKey]) {
      simForm.value[itemKey] = {
        ...simForm.value[itemKey],
        ...res.params,
      }
    }
    nlParseExplanation.value = `${res?.method === 'ai_llm' ? 'AI 已解析' : '规则已解析'}：${res?.explanation || '已自动回填下方参数，请核对后点确认生成'}`
  } catch (err) {
    if (!controller.signal.aborted) errorMessage.value = err?.message || '解析模拟要求失败'
  } finally {
    if (controller === parseController) nlParsing.value = false
  }
}

async function handleBuildRegion() {
  if (!activeDraft.value) return
  building.value = true
  clearNotices()
  try {
    const res = await buildIntakeDraft(activeDraft.value.draft_id, {
      syncPostgis: syncPostgisOnBuild.value,
    })
    if (res?.draft) updateActiveDraftInList(res.draft)
    if (res?.ok) emit('region-imported', { regionId: res.region_id, publishedOnly: true })
    // 刷新已注册地区列表，便于后续渐进替换立即可见
    fetchManagedRegionsForReplace()
      .then(managedRes => {
        managedRegions.value = Array.isArray(managedRes?.regions) ? managedRes.regions : managedRegions.value
      })
      .catch(() => {})
    successMessage.value = `新地区「${activeDraft.value.name}」已构建并注册完成！点击下方按钮即可立即切换体验。`
  } catch (err) {
    errorMessage.value = err?.message || '构建研究区失败'
  } finally {
    building.value = false
  }
}

function handleSwitchToBuiltRegion() {
  const regionId = activeDraft.value?.build_result?.region_id || activeDraft.value?.region_id
  if (!regionId) return
  emit('region-imported', { regionId })
}

// ---- 渠道与白名单管理 ----
function handleAddOfficialDomain() {
  if (!sourceProfile.value) return
  const cleaned = newDomainText.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (!cleaned) return
  if (!sourceProfile.value.official_domains.includes(cleaned)) {
    sourceProfile.value.official_domains.push(cleaned)
  }
  newDomainText.value = ''
}

function handleRemoveOfficialDomain(domain) {
  if (!sourceProfile.value) return
  sourceProfile.value.official_domains = sourceProfile.value.official_domains.filter(d => d !== domain)
}

function handleAddCustomSource() {
  if (!sourceProfile.value) return
  const url = newCustomUrl.value.trim()
  if (!/^https?:\/\/.+/.test(url)) {
    errorMessage.value = '自定义网站地址必须以 http:// 或 https:// 开头'
    return
  }
  sourceProfile.value.custom_sources.push({
    id: `custom_${Date.now()}`,
    name: newCustomName.value.trim() || url,
    url,
    category: newCustomCategory.value,
    enabled: true,
    notes: newCustomNotes.value.trim(),
  })
  newCustomName.value = ''
  newCustomUrl.value = ''
  newCustomNotes.value = ''
  errorMessage.value = ''
}

function handleRemoveCustomSource(id) {
  if (!sourceProfile.value) return
  sourceProfile.value.custom_sources = sourceProfile.value.custom_sources.filter(s => s.id !== id)
}

async function handleSaveSourceProfile() {
  if (!sourceProfile.value) return
  savingProfile.value = true
  clearNotices()
  try {
    sourceProfile.value = await saveSourceProfile({
      official_domains: sourceProfile.value.official_domains,
      channels: sourceProfile.value.channels.map((ch, idx) => ({
        id: ch.id,
        enabled: ch.enabled,
        priority: idx + 1,
      })),
      custom_sources: sourceProfile.value.custom_sources,
    })
    successMessage.value = '已保存官方域名白名单与自定义资料渠道配置'
    sourceDrawerOpen.value = false
  } catch (err) {
    errorMessage.value = err?.message || '保存渠道配置失败'
  } finally {
    savingProfile.value = false
  }
}

// 捕获阶段 Esc：若渠道设置抽屉已打开（且手绘边界子弹窗未打开），优先收起抽屉而非关闭外层主弹窗
function handleCaptureKeydown(event) {
  if (boundaryDrawOpen.value) return
  if (sourceDrawerOpen.value && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    sourceDrawerOpen.value = false
  }
}

onMounted(() => {
  void loadInitialState()
  window.addEventListener('keydown', handleCaptureKeydown, true)
})

onBeforeUnmount(() => {
  extractController?.abort()
  parseController?.abort()
  initController?.abort()
  initController = null
  if (highlightTimer) {
    clearTimeout(highlightTimer)
    highlightTimer = null
  }
  window.removeEventListener('keydown', handleCaptureKeydown, true)
})
</script>

<template>
  <div class="riw-studio" :class="{ 'is-dark': props.darkTheme }">
    <!-- 顶部三步导航条 + 渠道配置入口 -->
    <nav class="riw-stepper-bar" aria-label="导入新地区步骤">
      <ol class="riw-stepper">
        <li
          class="riw-step-item"
          :class="{ 'is-active': currentStep === 1, 'is-done': Boolean(activeDraft) && currentStep > 1 }"
        >
          <button type="button" class="riw-step-btn" @click="goToStep(1)">
            <span class="riw-step-num">{{ activeDraft && currentStep > 1 ? '✓' : '1' }}</span>
            <span class="riw-step-text">
              <strong>选择地区</strong>
              <small>新建、继续草稿或替换</small>
            </span>
          </button>
        </li>
        <li class="riw-step-sep" aria-hidden="true">›</li>
        <li
          class="riw-step-item"
          :class="{
            'is-active': currentStep === 2,
            'is-done': Boolean(activeDraft?.can_build) && currentStep > 2,
            'is-disabled': !activeDraft,
          }"
        >
          <button type="button" class="riw-step-btn" :disabled="!activeDraft" @click="goToStep(2)">
            <span class="riw-step-num">{{ activeDraft?.can_build && currentStep > 2 ? '✓' : '2' }}</span>
            <span class="riw-step-text">
              <strong>准备资料</strong>
              <small v-if="activeDraft">必填 {{ activeDraft.ready_required_count }}/{{ activeDraft.total_required_count }}</small>
              <small v-else>4+1 必填与可选层</small>
            </span>
          </button>
        </li>
        <li class="riw-step-sep" aria-hidden="true">›</li>
        <li
          class="riw-step-item"
          :class="{
            'is-active': currentStep === 3,
            'is-done': Boolean(activeDraft?.build_result?.ok),
            'is-disabled': !activeDraft,
          }"
        >
          <button type="button" class="riw-step-btn" :disabled="!activeDraft" @click="goToStep(3)">
            <span class="riw-step-num">{{ activeDraft?.build_result?.ok ? '✓' : '3' }}</span>
            <span class="riw-step-text">
              <strong>体检与上线</strong>
              <small>校验尺度并注册地图</small>
            </span>
          </button>
        </li>
      </ol>

      <div class="riw-stepper-tools">
        <button
          type="button"
          class="riw-btn is-ghost is-sm"
          :class="{ 'is-active': sourceDrawerOpen }"
          :disabled="!sourceProfile"
          @click="sourceDrawerOpen = !sourceDrawerOpen"
        >
          <span
            class="riw-key-dot"
            :class="sourceProfile?.secrets_status?.amap_web_service_key_configured ? 'is-ok' : 'is-warn'"
            aria-hidden="true"
          ></span>
          <span>{{ sourceDrawerOpen ? '返回导入步骤' : `渠道与官网设置（${enabledChannelCount}）` }}</span>
        </button>
      </div>
    </nav>

    <!-- 全局反馈条 -->
    <div v-if="errorMessage" class="riw-banner is-error" role="alert">
      <span>{{ errorMessage }}</span>
      <button type="button" class="riw-banner-x" aria-label="关闭提示" @click="errorMessage = ''">×</button>
    </div>
    <div v-else-if="successMessage" class="riw-banner is-success" role="status">
      <span>{{ successMessage }}</span>
      <button type="button" class="riw-banner-x" aria-label="关闭提示" @click="successMessage = ''">×</button>
    </div>

    <!-- 隐藏单文件上传控件 -->
    <input
      ref="fileInputRef"
      type="file"
      accept=".csv,.geojson,.json,application/json,text/csv"
      class="riw-hidden-input"
      @change="handleFileSelected"
    />

    <!-- 独立视图：采集渠道、官方白名单与自定义网站配置（不打乱三步主线） -->
    <section v-if="sourceDrawerOpen && sourceProfile" class="riw-settings-view">
      <div class="riw-settings-head">
        <div>
          <h3>官方采集渠道与自定义网站设置</h3>
          <p class="riw-muted">
            系统默认仅通过官方/开放 GIS 接口与政府白名单获取资料；可增删指定网站、调整通道开关并查看本机密钥状态（不暴露明文 Key）。
          </p>
        </div>
        <div class="riw-secret-pills">
          <span class="riw-chip" :class="sourceProfile.secrets_status?.amap_web_service_key_configured ? 'is-ok' : 'is-warn'">
            高德 Web Key：{{ sourceProfile.secrets_status?.amap_web_service_key_configured ? '已就绪' : '未配置' }}
          </span>
          <span class="riw-chip" :class="sourceProfile.secrets_status?.ai_api_key_configured ? 'is-ok' : 'is-warn'">
            AI 抽取 Key：{{ sourceProfile.secrets_status?.ai_api_key_configured ? '已就绪' : '未配置' }}
          </span>
        </div>
      </div>

      <div class="riw-source-grid">
        <div class="riw-subcard">
          <h4>采集渠道开关（按优先级执行）</h4>
          <label v-for="ch in sourceProfile.channels" :key="ch.id" class="riw-channel-row">
            <input v-model="ch.enabled" type="checkbox" />
            <div class="riw-channel-info">
              <div class="riw-channel-title">
                <span>{{ ch.name }}</span>
                <span v-if="ch.requires_secret" class="riw-mini-tag" :class="ch.secret_configured ? 'is-ok' : 'is-warn'">
                  {{ ch.secret_configured ? '密钥就绪' : '需配置 Key' }}
                </span>
              </div>
              <small>{{ ch.description }}</small>
            </div>
          </label>
        </div>

        <div class="riw-subcard">
          <h4>官方域名白名单</h4>
          <div class="riw-domain-tags">
            <span v-for="domain in sourceProfile.official_domains" :key="domain" class="riw-domain-chip">
              {{ domain }}
              <button type="button" class="riw-chip-x" :aria-label="`移除 ${domain}`" @click="handleRemoveOfficialDomain(domain)">×</button>
            </span>
          </div>
          <div class="riw-inline-add">
            <input
              v-model="newDomainText"
              type="text"
              class="riw-input"
              placeholder="新增官方域名，如：henan.gov.cn"
              @keydown.enter.prevent="handleAddOfficialDomain"
            />
            <button type="button" class="riw-btn is-ghost is-sm" @click="handleAddOfficialDomain">添加</button>
          </div>

          <h4 class="riw-mt">用户自定义网站 / 远程直链</h4>
          <div v-if="sourceProfile.custom_sources.length" class="riw-custom-list">
            <div v-for="src in sourceProfile.custom_sources" :key="src.id" class="riw-custom-item">
              <div class="riw-custom-main">
                <strong>{{ src.name }}</strong>
                <span class="riw-mini-tag">{{ CATEGORY_OPTIONS.find(c => c.key === src.category)?.label || src.category }}</span>
                <a :href="src.url" target="_blank" rel="noopener noreferrer" class="riw-link">{{ src.url }}</a>
              </div>
              <button type="button" class="riw-btn is-ghost is-sm is-danger-text" @click="handleRemoveCustomSource(src.id)">移除</button>
            </div>
          </div>
          <div class="riw-custom-add-grid">
            <input v-model="newCustomName" type="text" class="riw-input" placeholder="来源名称（如：洛阳统计公报）" />
            <input v-model="newCustomUrl" type="url" class="riw-input" placeholder="https://..." />
            <select v-model="newCustomCategory" class="riw-select">
              <option v-for="opt in CATEGORY_OPTIONS" :key="opt.key" :value="opt.key">{{ opt.label }}</option>
            </select>
            <button type="button" class="riw-btn is-ghost is-sm" @click="handleAddCustomSource">+ 加入</button>
          </div>
        </div>
      </div>

      <div class="riw-settings-foot">
        <button type="button" class="riw-btn is-ghost" @click="sourceDrawerOpen = false">取消返回</button>
        <button type="button" class="riw-btn is-primary" :disabled="savingProfile" @click="handleSaveSourceProfile">
          {{ savingProfile ? '保存中…' : '保存渠道与官网设置' }}
        </button>
      </div>
    </section>

    <!-- 主内容区域 -->
    <div v-else-if="loadingInitial" class="riw-loading-box">正在加载地区导入工作台…</div>

    <!-- ==================== STEP 1：选择地区（起步页） ==================== -->
    <div v-else-if="currentStep === 1" class="riw-step1-scroll">
      <!-- 卡片 1：新建目标研究区 -->
      <section class="riw-hero-card">
        <div class="riw-hero-head">
          <span class="riw-hero-badge">快速起步</span>
          <h3>输入一个新地区，自动生成标准资料清单</h3>
          <p class="riw-muted">
            系统会自动生成「5 项必填 + 4 项可选」采集清单，支持官方 GIS 一键拉取、AI 官网指标抽取、手动上传与透明模拟补齐。
          </p>
        </div>

        <form class="riw-hero-form" @submit.prevent="handleCreateDraft">
          <input
            v-model="regionQueryInput"
            type="text"
            class="riw-input is-hero"
            maxlength="80"
            placeholder="输入城市或区县名称，例如：洛阳市洛龙区、郑州经开区…"
            aria-label="目标新地区名称"
          />
          <button type="submit" class="riw-btn is-primary is-lg" :disabled="creatingDraft">
            {{ creatingDraft ? '正在创建清单…' : '创建并开始准备资料 →' }}
          </button>
        </form>

        <div class="riw-quick-row">
          <span class="riw-quick-label">快速填入示例：</span>
          <button
            v-for="example in QUICK_REGION_EXAMPLES"
            :key="example"
            type="button"
            class="riw-example-chip"
            @click="regionQueryInput = example"
          >
            {{ example }}
          </button>
        </div>
      </section>

      <!-- 双列辅助区：左「继续未完成草稿」 / 右「已有地区数据升级替换」 -->
      <div class="riw-step1-grid">
        <section class="riw-entry-panel">
          <header class="riw-panel-head">
            <div>
              <h4>继续未完成的导入草稿</h4>
              <small class="riw-muted">草稿实时保存于本地工作目录，随时可续传</small>
            </div>
            <span class="riw-count-pill">{{ drafts.length }}</span>
          </header>

          <div v-if="drafts.length === 0" class="riw-panel-empty">
            暂无进行中的草稿，请在上方输入地区名称新建。
          </div>

          <ul v-else class="riw-draft-cards">
            <li
              v-for="d in drafts"
              :key="d.draft_id"
              class="riw-draft-card"
              :class="{ 'is-selected': activeDraft?.draft_id === d.draft_id }"
            >
              <div class="riw-draft-card-main">
                <div class="riw-draft-card-title">
                  <strong>{{ d.name }}</strong>
                  <code class="riw-file-code">{{ d.region_id }}</code>
                  <span v-if="d.status === 'built'" class="riw-mini-tag is-ok">已上线</span>
                  <span v-else-if="d.is_simulated" class="riw-mini-tag is-sim">含模拟</span>
                </div>
                <div class="riw-mini-progress">
                  <div class="riw-mini-bar">
                    <span :style="{ width: `${Math.round((d.ready_required_count / Math.max(1, d.total_required_count)) * 100)}%` }"></span>
                  </div>
                  <small>必填 {{ d.ready_required_count }}/{{ d.total_required_count }}</small>
                </div>
              </div>

              <div class="riw-draft-card-ops">
                <button
                  type="button"
                  class="riw-btn is-primary is-sm"
                  @click="handleSelectDraft(d.draft_id, true)"
                >
                  继续整理
                </button>
                <template v-if="pendingDeleteDraftId === d.draft_id">
                  <button type="button" class="riw-btn is-danger-solid is-sm" @click="handleDeleteDraft(d)">确认</button>
                  <button type="button" class="riw-btn is-ghost is-sm" @click="pendingDeleteDraftId = ''">取消</button>
                </template>
                <button
                  v-else
                  type="button"
                  class="riw-btn is-ghost is-sm is-danger-text"
                  @click="pendingDeleteDraftId = d.draft_id"
                >
                  删除
                </button>
              </div>
            </li>
          </ul>
        </section>

        <section class="riw-entry-panel">
          <header class="riw-panel-head">
            <div>
              <h4>已有地区单文件替换升级</h4>
              <small class="riw-muted">保留现有图层，只替换 1 份真实数据即可原地重算 ETL</small>
            </div>
            <span class="riw-count-pill">{{ managedRegions.length }}</span>
          </header>

          <div v-if="loadingManagedRegions" class="riw-panel-empty">正在读取已注册研究区…</div>
          <div v-else-if="managedRegions.length === 0" class="riw-panel-empty">暂无已注册研究区记录。</div>
          <ul v-else class="riw-draft-cards">
            <li v-for="reg in managedRegions" :key="reg.id" class="riw-draft-card">
              <div class="riw-draft-card-main">
                <div class="riw-draft-card-title">
                  <strong>{{ reg.name }}</strong>
                  <code class="riw-file-code">{{ reg.id }}</code>
                </div>
                <div class="riw-muted">
                  <span class="riw-mini-tag" :class="reg.is_simulated ? 'is-sim' : 'is-ok'">
                    {{ reg.is_simulated ? `含模拟项：${(reg.simulated_keys || []).join('、') || '是'}` : '全实测基准' }}
                  </span>
                </div>
              </div>
              <div class="riw-draft-card-ops">
                <button
                  v-if="reg.replaceable"
                  type="button"
                  class="riw-btn is-ghost is-sm"
                  :disabled="preparingReplaceId === reg.id"
                  @click="handlePrepareReplaceRegion(reg.id)"
                >
                  {{ preparingReplaceId === reg.id ? '载入中…' : '替换数据 →' }}
                </button>
                <span v-else class="riw-mini-tag">受保护基准</span>
              </div>
            </li>
          </ul>
        </section>
      </div>
    </div>

    <!-- ==================== STEP 2 & STEP 3（左主流程 + 右常驻检查清单） ==================== -->
    <div v-else-if="activeDraft" class="riw-split-workspace">
      <!-- 左侧主内容滚动画布 -->
      <main class="riw-main-scroll">
        <!-- ========== STEP 2：准备资料 ========== -->
        <template v-if="currentStep === 2">
          <!-- 智能下一步引导卡 -->
          <section v-if="nextActionGuide" class="riw-guide-banner" :class="nextActionGuide.tone">
            <div class="riw-guide-copy">
              <span class="riw-guide-badge">{{ nextActionGuide.badge }}</span>
              <strong>{{ nextActionGuide.title }}</strong>
              <p>{{ nextActionGuide.desc }}</p>
            </div>
            <div class="riw-guide-actions">
              <template v-if="nextActionGuide.actionType === 'collect'">
                <button
                  type="button"
                  class="riw-btn is-primary"
                  :disabled="collectingGis || building"
                  @click="handleCollectOfficialGis(null, false)"
                >
                  {{ collectingGis ? '官方通道采集中…' : '一键官方通道采集' }}
                </button>
                <button type="button" class="riw-btn is-ghost" @click="boundaryDrawOpen = true">
                  地图手绘边界
                </button>
              </template>
              <template v-else-if="nextActionGuide.actionType === 'collect-missing'">
                <button
                  type="button"
                  class="riw-btn is-primary"
                  :disabled="collectingGis || building"
                  @click="handleCollectOfficialGis(null, false)"
                >
                  {{ collectingGis ? '官方通道采集中…' : '补采剩余官方资料' }}
                </button>
              </template>
              <template v-else>
                <button type="button" class="riw-btn is-primary" @click="goToStep(3)">
                  进入第 3 步：体检与上线 →
                </button>
              </template>
            </div>
          </section>

          <!-- 最近一次官方通道采集回执（可折叠关闭） -->
          <section v-if="collectSteps.length > 0" class="riw-collect-log">
            <div class="riw-report-head">
              <strong>官方通道采集回执</strong>
              <button type="button" class="riw-link-btn" @click="collectSteps = []">收起</button>
            </div>
            <ul class="riw-collect-list">
              <li v-for="(step, idx) in collectSteps" :key="`cs-${idx}`" :class="step.ok ? 'is-ok' : 'is-fail'">
                <span class="riw-mini-tag">{{ CATEGORY_OPTIONS.find(c => c.key === step.key)?.label || step.key }}</span>
                <span>{{ step.message }}</span>
              </li>
            </ul>
          </section>

          <!-- 必填 5 件套（按真实 GIS 依赖顺序：01 边界 → 02 路网 → 03 POI → 04 充电站 → 05 元信息） -->
          <div class="riw-group-header">
            <h4>必填资料（按顺序完成 5 项即可构建）</h4>
            <span class="riw-muted">支持官方自动拉取、本地文件上传与透明规则模拟</span>
          </div>

          <div class="riw-items-list">
            <article
              v-for="(item, idx) in requiredItems"
              :id="`riw-card-${item.key}`"
              :key="item.key"
              class="riw-item-card"
              :class="[STATUS_META[item.status]?.tone, { 'is-pulse': highlightedItemKey === item.key }]"
            >
              <div class="riw-item-index" :class="STATUS_META[item.status]?.tone">
                {{ isItemDone(item.status) ? '✓' : `0${idx + 1}` }}
              </div>

              <div class="riw-item-main">
                <div class="riw-item-head">
                  <strong class="riw-item-title">{{ item.label }}</strong>
                  <span class="riw-status-pill" :class="STATUS_META[item.status]?.tone">
                    {{ STATUS_META[item.status]?.label || item.status }}
                  </span>
                  <span v-if="item.record_count != null" class="riw-mini-tag">{{ item.record_count }} 条</span>
                  <a :href="getIntakeTemplateUrl(item.key)" download class="riw-template-link">下载模板 ↗</a>
                </div>
                <p class="riw-item-desc">{{ item.summary || item.description }}</p>

                <!-- 仅在尚未就绪时显示官方参考入口，减少视觉干扰 -->
                <div v-if="!isItemDone(item.status) && item.official_hints?.length" class="riw-hints-row">
                  <span class="riw-muted">官方参考：</span>
                  <a
                    v-for="hint in item.official_hints"
                    :key="hint.url"
                    :href="hint.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="riw-link"
                  >
                    {{ hint.label }} ↗
                  </a>
                </div>
              </div>

              <div class="riw-item-actions">
                <button
                  v-if="item.key !== 'region_meta'"
                  type="button"
                  class="riw-btn is-sm"
                  :class="isItemDone(item.status) ? 'is-ghost' : 'is-collect-btn'"
                  :disabled="collectingGis || busyItemKey === item.key"
                  @click="handleCollectOfficialGis([item.key], true)"
                >
                  {{ busyItemKey === item.key && collectingGis ? '采集中…' : '自动采集' }}
                </button>
                <button
                  v-if="item.key === 'boundary'"
                  type="button"
                  class="riw-btn is-ghost is-sm"
                  @click="boundaryDrawOpen = true"
                >
                  地图手绘
                </button>
                <button
                  v-if="item.key === 'region_meta'"
                  type="button"
                  class="riw-btn is-sm"
                  :class="isItemDone(item.status) ? 'is-ghost' : 'is-collect-btn'"
                  @click="toggleAiExtractPanel"
                >
                  {{ aiExtractOpen ? '收起抽取' : 'AI 官网抽取' }}
                </button>
                <button
                  v-if="item.key === 'region_meta'"
                  type="button"
                  class="riw-btn is-ghost is-sm"
                  @click="aiExtractOpen = false; expandedSimKey = ''; expandedEditorKey = expandedEditorKey === 'region_meta' ? '' : 'region_meta'"
                >
                  {{ expandedEditorKey === 'region_meta' ? '收起表单' : '手动填写' }}
                </button>
                <button
                  v-else
                  type="button"
                  class="riw-btn is-ghost is-sm"
                  :disabled="busyItemKey === item.key"
                  @click="triggerItemFileUpload(item.key)"
                >
                  {{ busyItemKey === item.key && !collectingGis ? '上传中…' : '上传文件' }}
                </button>
                <button
                  v-if="item.simulatable"
                  type="button"
                  class="riw-btn is-sim-btn is-sm"
                  :disabled="busyItemKey === item.key"
                  @click="toggleSimPanel(item.key)"
                >
                  {{ expandedSimKey === item.key ? '收起模拟' : '按要求模拟' }}
                </button>
              </div>

              <!-- region_meta AI 官网指标抽取面板 -->
              <div v-if="item.key === 'region_meta' && aiExtractOpen" class="riw-inline-drawer">
                <div class="riw-muted">
                  粘贴 1–4 个官方域名白名单或自定义渠道中的网页链接（每行 1 个），AI 合规抓取正文并仅输出带<strong>原文摘录与真实出处 URL</strong>的数值。
                </div>
                <textarea
                  v-model="aiExtractUrlsText"
                  rows="2"
                  class="riw-textarea"
                  placeholder="例如：https://www.ly.gov.cn/xxx/2025年统计公报.html"
                ></textarea>
                <div class="riw-drawer-foot">
                  <button type="button" class="riw-btn is-primary is-sm" :disabled="aiExtracting" @click="handleRunAiExtractMeta">
                    {{ aiExtracting ? '抓取并 AI 抽取中…' : '合规抓取并抽取指标' }}
                  </button>
                </div>
                <div v-if="aiExtractResult" class="riw-extract-result">
                  <p class="riw-muted"><strong>{{ aiExtractResult.notice }}</strong></p>
                  <p v-if="aiExtractResult.pending_fields?.length" class="riw-muted">
                    待人工复核（未自动采纳）：{{ aiExtractResult.pending_fields.map(key => indicatorLabels[key] || key).join('、') }}
                  </p>
                  <ul v-if="aiExtractResult.evidence?.length" class="riw-collect-list">
                    <li v-for="(ev, eIdx) in aiExtractResult.evidence" :key="`ev-${eIdx}`">
                      <span class="riw-mini-tag is-ok">{{ indicatorLabels[ev.field] || ev.field }} = {{ ev.value }}</span>
                      <span>「{{ ev.quote }}」</span>
                      <a :href="ev.source_url" target="_blank" rel="noopener noreferrer" class="riw-link">原文 ↗</a>
                    </li>
                  </ul>
                  <ul v-if="aiExtractResult.blocked_sources?.length" class="riw-collect-list">
                    <li v-for="(blk, bIdx) in aiExtractResult.blocked_sources" :key="`blk-${bIdx}`" class="is-fail">
                      <span class="riw-mini-tag is-warn">需人工查阅</span>
                      <span>{{ blk.reason }}</span>
                      <a :href="blk.url" target="_blank" rel="noopener noreferrer" class="riw-link">打开网页 ↗</a>
                    </li>
                  </ul>
                  <div v-if="aiExtractResult.ok" class="riw-drawer-foot">
                    <button type="button" class="riw-btn is-primary is-sm" @click="handleAdoptAiExtractedMeta">
                      采纳抽取结果并写入元信息
                    </button>
                  </div>
                </div>
              </div>

              <!-- region_meta 手动参数表单 -->
              <form v-if="item.key === 'region_meta' && expandedEditorKey === 'region_meta'" class="riw-inline-drawer" @submit.prevent="handleSaveMetaForm">
                <div class="riw-form-grid">
                  <label>
                    <span>研究区 ID</span>
                    <input v-model="metaForm.region_id" type="text" class="riw-input" required />
                  </label>
                  <label>
                    <span>新能源汽车保有量（辆 · 必填）</span>
                    <input v-model="metaForm.ev_total_vehicles" type="number" step="0.1" min="1" class="riw-input" placeholder="如：18500" required />
                  </label>
                  <label>
                    <span>基准地价（元/㎡ · 可选）</span>
                    <input v-model="metaForm.base_land_price_per_m2" type="number" step="10" min="1" class="riw-input" placeholder="如：1800" />
                  </label>
                  <label>
                    <span>参考电价（元/kWh · 可选）</span>
                    <input v-model="metaForm.electricity_price_yuan_kwh" type="number" step="0.01" min="0.01" class="riw-input" placeholder="如：0.68" />
                  </label>
                  <label>
                    <span>参考服务费（元/kWh · 可选）</span>
                    <input v-model="metaForm.service_fee_yuan_kwh" type="number" step="0.01" min="0" class="riw-input" placeholder="如：0.42" />
                  </label>
                  <label>
                    <span>官方数据出处网址（可选）</span>
                    <textarea v-model="metaForm.source_urls" class="riw-input" rows="2" placeholder="每行一个来源网址"></textarea>
                  </label>
                </div>
                <div class="riw-drawer-foot">
                  <button type="submit" class="riw-btn is-primary is-sm" :disabled="busyItemKey === 'region_meta'">保存元信息</button>
                </div>
              </form>

              <!-- 按要求模拟配置面板 -->
              <div v-if="expandedSimKey === item.key" class="riw-inline-drawer is-sim-drawer">
                <div class="riw-sim-notice">
                  模拟数据将明确记录 <code>is_simulated = true</code> 与生成规则到 <code>provenance.json</code>，不会与实测数据混淆。
                </div>
                <div class="riw-nl-bar">
                  <input
                    v-model="nlSimPrompt"
                    type="text"
                    class="riw-input"
                    placeholder="用中文描述模拟要求（如：按县域水平生成 18 座主干道快充站，平均 8 枪）…"
                    @keydown.enter.prevent="handleAiParseSimRequirement(item.key)"
                  />
                  <button
                    type="button"
                    class="riw-btn is-sim-btn is-sm"
                    :disabled="nlParsing"
                    @click="handleAiParseSimRequirement(item.key)"
                  >
                    {{ nlParsing ? '解析中…' : 'AI 转为参数' }}
                  </button>
                </div>
                <div v-if="nlParseExplanation" class="riw-muted">{{ nlParseExplanation }}</div>

                <template v-if="item.key === 'region_meta'">
                  <div class="riw-form-grid">
                    <label>
                      <span>估算方式</span>
                      <select v-model="simForm.region_meta.mode" class="riw-select">
                        <option value="city_ratio">市级官方总量 × 本区占比</option>
                        <option value="poi_rate">估算人口 × 千人保有率</option>
                      </select>
                    </label>
                    <template v-if="simForm.region_meta.mode === 'city_ratio'">
                      <label>
                        <span>市级 EV 总量（辆）</span>
                        <input v-model.number="simForm.region_meta.city_ev_total" type="number" min="100" class="riw-input" />
                      </label>
                      <label>
                        <span>本区占比（0.01–1.0）</span>
                        <input v-model.number="simForm.region_meta.district_share_ratio" type="number" step="0.01" min="0.01" max="1" class="riw-input" />
                      </label>
                    </template>
                    <template v-else>
                      <label>
                        <span>估算常住人口（万人）</span>
                        <input v-model.number="simForm.region_meta.estimated_population_wan" type="number" step="1" min="1" class="riw-input" />
                      </label>
                      <label>
                        <span>千人保有率（辆/千人）</span>
                        <input v-model.number="simForm.region_meta.ev_per_1000_residents" type="number" step="1" min="1" class="riw-input" />
                      </label>
                    </template>
                    <label>
                      <span>参考基准地价（元/㎡）</span>
                      <input v-model.number="simForm.region_meta.base_land_price_per_m2" type="number" min="100" class="riw-input" />
                    </label>
                    <label>
                      <span>参考电价（元/千瓦时）</span>
                      <input v-model.number="simForm.region_meta.electricity_price_yuan_kwh" type="number" min="0.01" step="0.01" class="riw-input" />
                    </label>
                    <label>
                      <span>服务费（元/千瓦时，可为 0）</span>
                      <input v-model.number="simForm.region_meta.service_fee_yuan_kwh" type="number" min="0" step="0.01" class="riw-input" />
                    </label>
                    <label>
                      <span>备注要求（可选）</span>
                      <input v-model="simForm.region_meta.user_requirement" type="text" class="riw-input" placeholder="如：按三线城市中心区口径估算" />
                    </label>
                  </div>
                </template>

                <template v-else-if="item.key === 'pois'">
                  <div class="riw-form-grid">
                    <label>
                      <span>城市片区画像</span>
                      <select v-model="simForm.pois.profile" class="riw-select">
                        <option value="balanced">均衡城区（居住 34% / 工作 22% / 商业 20%）</option>
                        <option value="urban_core">老城核心商圈（商业 30% / 居住 28%）</option>
                        <option value="campus">高校与科教片区（公服 24% / 工作 24%）</option>
                        <option value="industrial">产业经开区（工作 44% / 居住 18%）</option>
                      </select>
                    </label>
                    <label>
                      <span>模拟 POI 总条数（20–1000）</span>
                      <input v-model.number="simForm.pois.count" type="number" min="20" max="1000" class="riw-input" />
                    </label>
                    <label>
                      <span>备注要求（可选）</span>
                      <input v-model="simForm.pois.user_requirement" type="text" class="riw-input" placeholder="如：偏重高校与周边商圈" />
                    </label>
                  </div>
                </template>

                <template v-else-if="item.key === 'stations'">
                  <div class="riw-form-grid">
                    <label>
                      <span>模拟补齐方式</span>
                      <select v-model="simForm.stations.mode" class="riw-select">
                        <option value="generate_from_scratch">从零生成示范充电站（沿真实边界与路网）</option>
                        <option value="fill_missing_fields">仅补全已上传站点的缺失枪数/电价</option>
                      </select>
                    </label>
                    <label>
                      <span>供给档位</span>
                      <select v-model="simForm.stations.tier" class="riw-select">
                        <option value="conservative">保守（6 快 + 4 慢 · 60kW）</option>
                        <option value="baseline">基准（10 快 + 4 慢 · 120kW）</option>
                        <option value="optimistic">充裕（16 快 + 6 慢 · 120kW）</option>
                      </select>
                    </label>
                    <template v-if="simForm.stations.mode === 'generate_from_scratch'">
                      <label>
                        <span>分布策略</span>
                        <select v-model="simForm.stations.strategy" class="riw-select">
                          <option value="road_arterial">优先贴近真实道路节点</option>
                          <option value="uniform">边界内均匀分布</option>
                        </select>
                      </label>
                      <label>
                        <span>模拟站点数量（3–120）</span>
                        <input v-model.number="simForm.stations.station_count" type="number" min="3" max="120" class="riw-input" />
                      </label>
                      <label>
                        <span>平均直流快充枪数</span>
                        <input v-model.number="simForm.stations.dc_guns_avg" type="number" min="2" max="40" class="riw-input" />
                      </label>
                    </template>
                    <label>
                      <span>备注要求（可选）</span>
                      <input v-model="simForm.stations.user_requirement" type="text" class="riw-input" placeholder="如：参考县城主干道快充站布局" />
                    </label>
                  </div>
                </template>

                <div class="riw-drawer-foot">
                  <button type="button" class="riw-btn is-primary is-sm" :disabled="busyItemKey === item.key" @click="handleRunSimulate(item.key)">
                    {{ busyItemKey === item.key ? '生成中…' : '确认按规则模拟生成' }}
                  </button>
                </div>
              </div>
            </article>
          </div>

          <!-- 可选 4 项增强图层（默认折叠手风琴，减少首屏噪音） -->
          <section class="riw-accordion">
            <button
              type="button"
              class="riw-accordion-head"
              :aria-expanded="optionalAccordionOpen"
              @click="optionalAccordionOpen = !optionalAccordionOpen"
            >
              <div class="riw-accordion-title">
                <strong>可选增强图层（建筑轮廓 / 水系 / 安全红线 / 变电站）</strong>
                <span class="riw-mini-tag">已就绪 {{ optionalReadyCount }}/{{ optionalItems.length }}</span>
                <small class="riw-muted">缺失时自动降级，不影响正常构建</small>
              </div>
              <span class="riw-accordion-arrow">{{ optionalAccordionOpen ? '收起 ▴' : '展开配置 ▾' }}</span>
            </button>

            <div v-if="optionalAccordionOpen" class="riw-accordion-body">
              <article
                v-for="item in optionalItems"
                :id="`riw-card-${item.key}`"
                :key="item.key"
                class="riw-item-card is-compact"
                :class="[STATUS_META[item.status]?.tone, { 'is-pulse': highlightedItemKey === item.key }]"
              >
                <div class="riw-item-index is-opt">选</div>
                <div class="riw-item-main">
                  <div class="riw-item-head">
                    <strong class="riw-item-title">{{ item.label }}</strong>
                    <span class="riw-status-pill" :class="STATUS_META[item.status]?.tone">
                      {{ STATUS_META[item.status]?.label || item.status }}
                    </span>
                    <code class="riw-file-code">{{ item.filename || item.expected_filename }}</code>
                  </div>
                  <p class="riw-item-desc">{{ item.summary || item.description }}</p>
                </div>

                <div class="riw-item-actions">
                  <button
                    type="button"
                    class="riw-btn is-ghost is-sm"
                    :disabled="collectingGis || busyItemKey === item.key"
                    @click="handleCollectOfficialGis([item.key], true)"
                  >
                    自动采集
                  </button>
                  <button
                    type="button"
                    class="riw-btn is-ghost is-sm"
                    :disabled="busyItemKey === item.key"
                    @click="triggerItemFileUpload(item.key)"
                  >
                    上传
                  </button>
                  <button
                    v-if="item.simulatable"
                    type="button"
                    class="riw-btn is-sim-btn is-sm"
                    @click="toggleSimPanel(item.key)"
                  >
                    模拟
                  </button>
                  <button
                    type="button"
                    class="riw-btn is-ghost is-sm"
                    :disabled="busyItemKey === item.key"
                    @click="handleSkipOptional(item.key)"
                  >
                    跳过
                  </button>
                </div>

                <div v-if="item.key === 'substations' && expandedSimKey === 'substations'" class="riw-inline-drawer is-sim-drawer">
                  <div class="riw-form-grid">
                    <label>
                      <span>参考变电站数量（1–12）</span>
                      <input v-model.number="simForm.substations.count" type="number" min="1" max="12" class="riw-input" />
                    </label>
                    <label>
                      <span>备注要求（可选）</span>
                      <input v-model="simForm.substations.user_requirement" type="text" class="riw-input" placeholder="如：按 110kV 外围接入参考生成" />
                    </label>
                  </div>
                  <div class="riw-drawer-foot">
                    <button type="button" class="riw-btn is-primary is-sm" :disabled="busyItemKey === 'substations'" @click="handleRunSimulate('substations')">
                      确认生成模拟变电站
                    </button>
                  </div>
                </div>
              </article>
            </div>
          </section>
        </template>

        <!-- ========== STEP 3：体检与上线 ========== -->
        <template v-else-if="currentStep === 3">
          <!-- 构建成功里程碑卡 -->
          <section v-if="activeDraft.build_result?.ok" class="riw-milestone-card">
            <div class="riw-milestone-icon" aria-hidden="true">✓</div>
            <div class="riw-milestone-copy">
              <strong>新地区「{{ activeDraft.name }}」已成功构建并注册！</strong>
              <p>
                产物目录：<code>{{ activeDraft.build_result.output_rel_dir }}</code>
                <span v-if="activeDraft.build_result.postgis_note"> · {{ activeDraft.build_result.postgis_note }}</span>
              </p>
            </div>
            <button type="button" class="riw-btn is-primary is-lg" @click="handleSwitchToBuiltRegion">
              立即切换至「{{ activeDraft.name }}」→
            </button>
          </section>

          <!-- 数据来源透明度总览 -->
          <section class="riw-release-card">
            <div class="riw-release-head">
              <div>
                <h4>数据来源与构成确认</h4>
                <p class="riw-muted">所有规则模拟项都会明确写入 provenance.json，绝不伪装为官方实测；上线后随时可在第 1 步单文件替换升级。</p>
              </div>
              <span class="riw-chip" :class="activeDraft.is_simulated ? 'is-sim' : 'is-ok'">
                {{ activeDraft.is_simulated ? '含透明模拟项' : '全实测/手填' }}
              </span>
            </div>

            <div class="riw-stat-strip">
              <div class="riw-stat-box">
                <span>实测 / 手填</span>
                <strong>{{ provenanceStats.realCount }} 项</strong>
              </div>
              <div class="riw-stat-box is-sim">
                <span>规则模拟</span>
                <strong>{{ provenanceStats.simCount }} 项</strong>
              </div>
              <div class="riw-stat-box">
                <span>跳过 / 未填可选</span>
                <strong>{{ provenanceStats.skippedCount + provenanceStats.missingCount }} 项</strong>
              </div>
            </div>

            <div v-if="missingRequiredItems.length > 0" class="riw-blocker-box">
              <strong>尚有 {{ missingRequiredItems.length }} 项必填资料未满足，暂不可构建：</strong>
              <div class="riw-blocker-links">
                <button
                  v-for="miss in missingRequiredItems"
                  :key="miss.key"
                  type="button"
                  class="riw-btn is-ghost is-sm"
                  @click="jumpToItem(miss.key)"
                >
                  去补充「{{ miss.label }}」→
                </button>
              </div>
            </div>
          </section>

          <!-- 发布动作 1：导入前深度体检 -->
          <section class="riw-release-card">
            <div class="riw-release-head">
              <div>
                <h4>① 运行导入前深度体检（validate-region.mjs）</h4>
                <p class="riw-muted">检查坐标系 WGS84、边界拓扑、路网连通性、站桩字段，并按面积自动推算网格与泰森尺度。</p>
              </div>
              <button
                type="button"
                class="riw-btn is-ghost"
                :disabled="validating || building"
                @click="handleValidateDraft"
              >
                {{ validating ? '正在体检…' : activeDraft.validation_report ? '重新运行体检' : '运行深度体检' }}
              </button>
            </div>

            <div v-if="activeDraft.validation_report" class="riw-report-box">
              <div class="riw-report-head">
                <span class="riw-chip" :class="activeDraft.validation_report.ok ? 'is-ok' : 'is-warn'">
                  {{ activeDraft.validation_report.ok ? '体检通过' : '发现阻塞项' }}
                </span>
                <span v-if="activeDraft.validation_report.scaleProfile" class="riw-muted">
                  推荐尺度：{{ activeDraft.validation_report.scaleProfile.scaleTier }} · 网格 {{ activeDraft.validation_report.scaleProfile.analysisGridSideM }}m · 泰森 {{ activeDraft.validation_report.scaleProfile.voronoiCellSizeM }}m
                </span>
              </div>
              <ul v-if="activeDraft.validation_report.errors?.length" class="riw-report-list is-error">
                <li v-for="(err, idx) in activeDraft.validation_report.errors" :key="`e-${idx}`">{{ err }}</li>
              </ul>
              <ul v-if="activeDraft.validation_report.warnings?.length" class="riw-report-list is-warn">
                <li v-for="(warn, idx) in activeDraft.validation_report.warnings" :key="`w-${idx}`">{{ warn }}</li>
              </ul>
            </div>
          </section>

          <!-- 发布动作 2：执行多城市 ETL 并注册 -->
          <section class="riw-release-card is-launch">
            <div class="riw-release-head">
              <div>
                <h4>② 一键构建并注册到主地图（import-region.mjs）</h4>
                <p class="riw-muted">自动执行网格聚合、车程矩阵、覆盖评估、候选选址预计算，并自动写入城市注册清单。</p>
              </div>
            </div>

            <div class="riw-launch-controls">
              <label class="riw-checkbox-inline">
                <input v-model="syncPostgisOnBuild" type="checkbox" />
                <span>构建后同时同步充电站至 PostGIS 空间索引表（需本机数据库在线）</span>
              </label>
              <button
                type="button"
                class="riw-btn is-primary is-lg"
                :disabled="!activeDraft.can_build || building"
                @click="handleBuildRegion"
              >
                {{ building ? '正在运行多城市 ETL 构建…' : activeDraft.build_result?.ok ? '重新构建并刷新产物' : '一键构建并注册地区' }}
              </button>
            </div>
          </section>
        </template>
      </main>

      <!-- 右侧常驻检查清单侧栏（272px，任意步骤一目了然，点击直达对应卡片） -->
      <aside class="riw-checklist-rail" aria-label="导入进度与检查清单">
        <div class="riw-rail-head">
          <div class="riw-rail-title-row">
            <strong>{{ activeDraft.name }}</strong>
            <button type="button" class="riw-link-btn" @click="goToStep(1)">切换地区</button>
          </div>
          <code class="riw-file-code">{{ activeDraft.region_id }}</code>

          <div class="riw-rail-progress">
            <div class="riw-rail-progress-text">
              <span>必填就绪度</span>
              <strong>{{ activeDraft.ready_required_count }} / {{ activeDraft.total_required_count }}</strong>
            </div>
            <div class="riw-progress-track">
              <div class="riw-progress-fill" :class="{ 'is-complete': activeDraft.can_build }" :style="{ width: `${requiredProgressPct}%` }"></div>
            </div>
          </div>
        </div>

        <div class="riw-rail-list-scroll">
          <div class="riw-rail-group-label">必填资料（点击定位）</div>
          <ul class="riw-rail-items">
            <li v-for="item in requiredItems" :key="`rail-${item.key}`">
              <button type="button" class="riw-rail-item-btn" @click="jumpToItem(item.key)">
                <span class="riw-rail-dot" :class="STATUS_META[item.status]?.tone"></span>
                <span class="riw-rail-item-name">{{ item.label }}</span>
                <span class="riw-rail-item-state" :class="STATUS_META[item.status]?.tone">
                  {{ STATUS_META[item.status]?.label || item.status }}
                </span>
              </button>
            </li>
          </ul>

          <div class="riw-rail-group-label riw-mt-sm">可选增强图层</div>
          <ul class="riw-rail-items">
            <li v-for="item in optionalItems" :key="`rail-opt-${item.key}`">
              <button type="button" class="riw-rail-item-btn" @click="jumpToItem(item.key)">
                <span class="riw-rail-dot" :class="STATUS_META[item.status]?.tone"></span>
                <span class="riw-rail-item-name">{{ item.label }}</span>
                <span class="riw-rail-item-state" :class="STATUS_META[item.status]?.tone">
                  {{ STATUS_META[item.status]?.label || item.status }}
                </span>
              </button>
            </li>
          </ul>
        </div>

        <div class="riw-rail-foot">
          <div class="riw-rail-keys">
            <span>
              <i class="riw-key-dot" :class="sourceProfile?.secrets_status?.amap_web_service_key_configured ? 'is-ok' : 'is-warn'"></i>
              高德
            </span>
            <span>
              <i class="riw-key-dot" :class="sourceProfile?.secrets_status?.ai_api_key_configured ? 'is-ok' : 'is-warn'"></i>
              AI 抽取
            </span>
          </div>
          <button type="button" class="riw-link-btn" @click="sourceDrawerOpen = true">配置渠道</button>
        </div>
      </aside>
    </div>

    <!-- 底部粘性动作条（永远给出唯一明确的主动作） -->
    <footer v-if="!sourceDrawerOpen" class="riw-sticky-footer">
      <span class="riw-footer-status">{{ footerSummaryText }}</span>

      <div class="riw-footer-actions">
        <template v-if="currentStep === 1">
          <button
            v-if="activeDraft"
            type="button"
            class="riw-btn is-primary"
            @click="goToStep(2)"
          >
            继续「{{ activeDraft.name }}」→
          </button>
        </template>

        <template v-else-if="currentStep === 2">
          <button type="button" class="riw-btn is-ghost" @click="goToStep(1)">← 切换地区</button>
          <button type="button" class="riw-btn is-primary" @click="goToStep(3)">
            下一步：体检与上线 →
          </button>
        </template>

        <template v-else>
          <button type="button" class="riw-btn is-ghost" @click="goToStep(2)">← 返回资料清单</button>
          <button
            v-if="activeDraft?.build_result?.ok"
            type="button"
            class="riw-btn is-primary"
            @click="handleSwitchToBuiltRegion"
          >
            立即切换至「{{ activeDraft.name }}」→
          </button>
          <button
            v-else
            type="button"
            class="riw-btn is-primary"
            :disabled="!activeDraft?.can_build || building"
            @click="handleBuildRegion"
          >
            {{ building ? '构建中…' : '一键构建并注册地区' }}
          </button>
        </template>
      </div>
    </footer>

    <!-- 地图手绘研究区边界子弹窗 -->
    <RegionBoundaryDrawModal
      v-if="boundaryDrawOpen && activeDraft"
      :open="boundaryDrawOpen"
      :region-id="activeDraft.region_id"
      :region-name="activeDraft.name"
      :dark-theme="props.darkTheme"
      @close="boundaryDrawOpen = false"
      @confirm="handleBoundaryDrawnConfirm"
    />
  </div>
</template>

<style scoped>
.riw-studio {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background-color: #e6ecf5;
  background-image:
    radial-gradient(rgba(15, 23, 42, 0.055) 1px, transparent 1px),
    linear-gradient(180deg, #e9eff7 0%, #e1e8f2 100%);
  background-size: 18px 18px, 100% 100%;
}

/* ---- 顶部三步导航条（L1 柔雾条） ---- */
.riw-stepper-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 20px;
  background: rgba(244, 247, 252, 0.92);
  border-bottom: 1px solid rgba(15, 23, 42, 0.08);
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.035);
}

.riw-stepper {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  align-items: center;
  gap: 10px;
}

.riw-step-sep {
  color: #cbd5e1;
  font-size: 16px;
  user-select: none;
}

.riw-step-btn {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 5px 10px 5px 6px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
  text-align: left;
  color: inherit;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.riw-step-btn:hover:not(:disabled) {
  background: #f1f5f9;
}

.riw-step-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.riw-step-item.is-active .riw-step-btn {
  background: rgba(37, 99, 235, 0.07);
  border-color: rgba(37, 99, 235, 0.22);
}

.riw-step-num {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  background: #e2e8f0;
  color: #475569;
  font-size: 12px;
  font-weight: 680;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.riw-step-item.is-active .riw-step-num {
  background: #2563eb;
  color: #ffffff;
}

.riw-step-item.is-done .riw-step-num {
  background: #10b981;
  color: #ffffff;
}

.riw-step-text {
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.riw-step-text strong {
  font-size: 12.5px;
  font-weight: 620;
  color: #0f172a;
}

.riw-step-text small {
  font-size: 11px;
  color: #64748b;
}

.riw-key-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #94a3b8;
}

.riw-key-dot.is-ok {
  background: #10b981;
}

.riw-key-dot.is-warn {
  background: #f59e0b;
}

/* ---- 反馈条 ---- */
.riw-banner {
  margin: 12px 20px 0;
  padding: 9px 12px;
  border-radius: 10px;
  font-size: 12.5px;
  line-height: 1.45;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.riw-banner.is-error {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #b91c1c;
}

.riw-banner.is-success {
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  color: #047857;
}

.riw-banner-x {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.riw-loading-box {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: #64748b;
}

/* ---- Step 1 起步页 ---- */
.riw-step1-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.riw-hero-card {
  padding: 20px 22px;
  border-radius: 15px;
  background: linear-gradient(135deg, rgba(239, 246, 255, 0.98) 0%, rgba(255, 255, 255, 0.96) 62%);
  border: 1px solid rgba(37, 99, 235, 0.22);
  box-shadow:
    0 2px 4px rgba(15, 23, 42, 0.04),
    0 12px 26px -12px rgba(37, 99, 235, 0.18);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.riw-hero-head h3 {
  margin: 6px 0 4px;
  font-size: 17px;
  font-weight: 680;
  color: #0f172a;
}

.riw-hero-badge {
  display: inline-flex;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
  font-size: 11px;
  font-weight: 640;
}

.riw-hero-form {
  display: flex;
  align-items: center;
  gap: 10px;
}

.riw-input.is-hero {
  flex: 1;
  height: 40px;
  font-size: 13.5px;
  padding: 0 14px;
}

.riw-quick-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.riw-quick-label {
  font-size: 12px;
  color: #64748b;
}

.riw-example-chip {
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: #ffffff;
  color: #334155;
  font-size: 12px;
  cursor: pointer;
}

.riw-example-chip:hover {
  border-color: #2563eb;
  color: #2563eb;
}

.riw-step1-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.riw-entry-panel {
  padding: 16px 18px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.94);
  border: 1px solid rgba(15, 23, 42, 0.08);
  box-shadow:
    0 1px 2px rgba(15, 23, 42, 0.05),
    0 10px 22px -12px rgba(15, 23, 42, 0.14);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.riw-panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.riw-panel-head h4 {
  margin: 0 0 2px;
  font-size: 14px;
  font-weight: 640;
  color: #0f172a;
}

.riw-count-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #475569;
  font-size: 11.5px;
  font-weight: 620;
  font-variant-numeric: tabular-nums;
}

.riw-panel-empty {
  padding: 26px 14px;
  text-align: center;
  border-radius: 10px;
  border: 1px dashed rgba(15, 23, 42, 0.14);
  font-size: 12.5px;
  color: #64748b;
}

.riw-draft-cards {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.riw-draft-card {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #f8fafc;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.riw-draft-card.is-selected {
  border-color: rgba(37, 99, 235, 0.35);
  background: rgba(37, 99, 235, 0.04);
}

.riw-draft-card-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.riw-draft-card-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13px;
}

.riw-mini-progress {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: #64748b;
}

.riw-mini-bar {
  width: 96px;
  height: 5px;
  border-radius: 999px;
  background: #e2e8f0;
  overflow: hidden;
}

.riw-mini-bar span {
  display: block;
  height: 100%;
  background: #2563eb;
  border-radius: 999px;
}

.riw-draft-card-ops {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* ---- Step 2 & 3 双栏工作区 ---- */
.riw-split-workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 272px;
}

.riw-main-scroll {
  min-width: 0;
  overflow-y: auto;
  padding: 16px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* 智能引导横幅 */
.riw-guide-banner {
  padding: 14px 16px;
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  border: 1px solid rgba(37, 99, 235, 0.22);
  background: rgba(37, 99, 235, 0.05);
}

.riw-guide-banner.is-warn {
  border-color: rgba(245, 158, 11, 0.34);
  background: rgba(245, 158, 11, 0.08);
}

.riw-guide-banner.is-ready {
  border-color: rgba(16, 185, 129, 0.35);
  background: rgba(16, 185, 129, 0.09);
}

.riw-guide-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.riw-guide-badge {
  font-size: 11px;
  font-weight: 660;
  color: #1d4ed8;
}

.riw-guide-banner.is-warn .riw-guide-badge {
  color: #b45309;
}

.riw-guide-banner.is-ready .riw-guide-badge {
  color: #047857;
}

.riw-guide-copy strong {
  font-size: 14px;
  color: #0f172a;
}

.riw-guide-copy p {
  margin: 0;
  font-size: 12px;
  color: #475569;
  line-height: 1.45;
}

.riw-guide-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.riw-group-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.riw-group-header h4 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 650;
  color: #0f172a;
}

.riw-items-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.riw-item-card {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr) auto;
  gap: 12px;
  padding: 13px 15px;
  border-radius: 13px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.96);
  box-shadow:
    0 1px 2px rgba(15, 23, 42, 0.045),
    0 8px 18px -10px rgba(15, 23, 42, 0.13);
  align-items: start;
  transition: transform 140ms ease, border-color 140ms ease, box-shadow 140ms ease;
}

.riw-item-card:hover {
  border-color: rgba(37, 99, 235, 0.28);
  box-shadow:
    0 2px 4px rgba(15, 23, 42, 0.05),
    0 10px 22px -10px rgba(37, 99, 235, 0.16);
}

.riw-item-card.is-pulse {
  border-color: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.22);
}

.riw-item-card.is-skipped {
  opacity: 0.78;
}

.riw-item-index {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: #f1f5f9;
  color: #475569;
  font-size: 11.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-variant-numeric: tabular-nums;
}

.riw-item-index.is-ready {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.riw-item-index.is-sim {
  background: rgba(124, 58, 237, 0.14);
  color: #6d28d9;
}

.riw-item-index.is-partial {
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
}

.riw-item-index.is-missing {
  background: rgba(239, 68, 68, 0.1);
  color: #b91c1c;
}

.riw-item-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.riw-item-title {
  font-size: 13.5px;
  font-weight: 640;
  color: #0f172a;
}

.riw-template-link {
  font-size: 11.5px;
  color: #64748b;
  text-decoration: none;
}

.riw-template-link:hover {
  color: #2563eb;
  text-decoration: underline;
}

.riw-status-pill {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.riw-status-pill.is-ready {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.riw-status-pill.is-sim {
  background: rgba(124, 58, 237, 0.14);
  color: #6d28d9;
}

.riw-status-pill.is-partial {
  background: rgba(245, 158, 11, 0.15);
  color: #b45309;
}

.riw-status-pill.is-missing {
  background: rgba(239, 68, 68, 0.11);
  color: #b91c1c;
}

.riw-status-pill.is-skipped {
  background: rgba(148, 163, 184, 0.18);
  color: #475569;
}

.riw-item-desc {
  margin: 4px 0 0;
  font-size: 12px;
  color: #475569;
  line-height: 1.45;
}

.riw-hints-row {
  margin-top: 5px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 11.5px;
}

.riw-item-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* 可选图层折叠手风琴 */
.riw-accordion {
  border-radius: 13px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.9);
  box-shadow: 0 4px 14px -8px rgba(15, 23, 42, 0.12);
  overflow: hidden;
}

.riw-accordion-head {
  width: 100%;
  padding: 12px 14px;
  border: 0;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
  color: inherit;
  text-align: left;
}

.riw-accordion-head:hover {
  background: #f8fafc;
}

.riw-accordion-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;
}

.riw-accordion-arrow {
  font-size: 12px;
  font-weight: 560;
  color: #2563eb;
  white-space: nowrap;
}

.riw-accordion-body {
  padding: 0 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  padding-top: 10px;
}

/* 行内展开抽屉 */
.riw-inline-drawer {
  grid-column: 1 / -1;
  margin-top: 4px;
  padding: 12px 14px;
  border-radius: 10px;
  background: #f8fafc;
  border: 1px solid rgba(15, 23, 42, 0.08);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.riw-inline-drawer.is-sim-drawer {
  background: rgba(124, 58, 237, 0.04);
  border-color: rgba(124, 58, 237, 0.2);
}

.riw-sim-notice {
  font-size: 12px;
  color: #5b21b6;
}

.riw-nl-bar {
  display: flex;
  gap: 8px;
  align-items: center;
}

.riw-nl-bar .riw-input {
  flex: 1;
}

.riw-form-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 9px;
}

.riw-form-grid label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: #475569;
}

.riw-drawer-foot {
  display: flex;
  justify-content: flex-end;
}

/* ---- Step 3 体检与发布 ---- */
.riw-milestone-card {
  padding: 16px 18px;
  border-radius: 14px;
  background: linear-gradient(135deg, rgba(16, 185, 129, 0.14) 0%, #ffffff 70%);
  border: 1px solid rgba(16, 185, 129, 0.35);
  display: flex;
  align-items: center;
  gap: 14px;
}

.riw-milestone-icon {
  width: 38px;
  height: 38px;
  border-radius: 999px;
  background: #10b981;
  color: #ffffff;
  font-size: 18px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.riw-milestone-copy {
  flex: 1;
  min-width: 0;
}

.riw-milestone-copy strong {
  font-size: 15px;
  color: #047857;
}

.riw-milestone-copy p {
  margin: 4px 0 0;
  font-size: 12px;
  color: #475569;
}

.riw-release-card {
  padding: 16px 18px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.96);
  border: 1px solid rgba(15, 23, 42, 0.08);
  box-shadow:
    0 1px 2px rgba(15, 23, 42, 0.045),
    0 10px 22px -12px rgba(15, 23, 42, 0.14);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.riw-release-card.is-launch {
  border-color: rgba(37, 99, 235, 0.24);
}

.riw-release-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
}

.riw-release-head h4 {
  margin: 0 0 3px;
  font-size: 14px;
  font-weight: 650;
  color: #0f172a;
}

.riw-stat-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.riw-stat-box {
  padding: 10px 12px;
  border-radius: 10px;
  background: #f8fafc;
  border: 1px solid rgba(15, 23, 42, 0.07);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.riw-stat-box span {
  font-size: 11.5px;
  color: #64748b;
}

.riw-stat-box strong {
  font-size: 16px;
  font-weight: 680;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.riw-stat-box.is-sim strong {
  color: #6d28d9;
}

.riw-blocker-box {
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.28);
  color: #92400e;
  font-size: 12.5px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.riw-blocker-links {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.riw-launch-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.riw-checkbox-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: #475569;
  cursor: pointer;
}

/* ---- 右侧常驻检查清单侧栏（L1 柔雾侧栏） ---- */
.riw-checklist-rail {
  background: linear-gradient(180deg, #f1f5fa 0%, #ebf0f7 100%);
  border-left: 1px solid rgba(15, 23, 42, 0.09);
  box-shadow: inset 1px 0 0 rgba(255, 255, 255, 0.65);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.riw-rail-head {
  padding: 14px 16px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.riw-rail-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.riw-rail-title-row strong {
  font-size: 14px;
  color: #0f172a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.riw-rail-progress {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 2px;
}

.riw-rail-progress-text {
  display: flex;
  justify-content: space-between;
  font-size: 11.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.riw-rail-progress-text strong {
  color: #0f172a;
}

.riw-progress-track {
  height: 6px;
  border-radius: 999px;
  background: #e2e8f0;
  overflow: hidden;
}

.riw-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: #2563eb;
  transition: width 220ms ease;
}

.riw-progress-fill.is-complete {
  background: #10b981;
}

.riw-rail-list-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 10px;
}

.riw-rail-group-label {
  padding: 0 6px 6px;
  font-size: 11px;
  font-weight: 640;
  color: #64748b;
}

.riw-mt-sm {
  margin-top: 12px;
}

.riw-rail-items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.riw-rail-item-btn {
  width: 100%;
  padding: 7px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  font-size: 12px;
  color: #1e293b;
  text-align: left;
}

.riw-rail-item-btn:hover {
  background: #f1f5f9;
}

.riw-rail-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
  background: #cbd5e1;
}

.riw-rail-dot.is-ready { background: #10b981; }
.riw-rail-dot.is-sim { background: #7c3aed; }
.riw-rail-dot.is-partial { background: #f59e0b; }
.riw-rail-dot.is-missing { background: #ef4444; }
.riw-rail-dot.is-skipped { background: #94a3b8; }

.riw-rail-item-name {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.riw-rail-item-state {
  font-size: 11px;
  color: #64748b;
  white-space: nowrap;
}

.riw-rail-item-state.is-ready { color: #047857; }
.riw-rail-item-state.is-sim { color: #6d28d9; }
.riw-rail-item-state.is-missing { color: #b91c1c; }

.riw-rail-foot {
  padding: 10px 14px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  color: #64748b;
}

.riw-rail-keys {
  display: flex;
  align-items: center;
  gap: 10px;
}

.riw-rail-keys span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

/* ---- 底部粘性动作条（L1 柔雾底栏） ---- */
.riw-sticky-footer {
  height: 54px;
  flex-shrink: 0;
  padding: 0 20px;
  background: rgba(244, 247, 252, 0.94);
  border-top: 1px solid rgba(15, 23, 42, 0.08);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.riw-footer-status {
  font-size: 12.5px;
  color: #475569;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.riw-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* ---- 渠道设置视图 ---- */
.riw-settings-view {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.riw-settings-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 14px;
}

.riw-settings-head h3 {
  margin: 0 0 4px;
  font-size: 15px;
  color: #0f172a;
}

.riw-secret-pills {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.riw-source-grid {
  display: grid;
  grid-template-columns: 1fr 1.25fr;
  gap: 14px;
}

.riw-subcard {
  background: #ffffff;
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 12px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.riw-subcard h4 {
  margin: 0;
  font-size: 13px;
  font-weight: 640;
}

.riw-mt {
  margin-top: 8px !important;
}

.riw-channel-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 0;
  border-bottom: 1px dashed rgba(15, 23, 42, 0.08);
  cursor: pointer;
}

.riw-channel-row:last-child {
  border-bottom: 0;
}

.riw-channel-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
}

.riw-channel-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 560;
}

.riw-channel-info small {
  color: #64748b;
  font-size: 11.5px;
}

.riw-domain-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.riw-domain-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 999px;
  background: #f1f5f9;
  font-size: 11.5px;
}

.riw-chip-x {
  border: 0;
  background: transparent;
  cursor: pointer;
  color: inherit;
  padding: 0 2px;
}

.riw-inline-add {
  display: flex;
  gap: 8px;
}

.riw-inline-add .riw-input {
  flex: 1;
}

.riw-custom-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.riw-custom-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  background: #f8fafc;
  font-size: 12px;
}

.riw-custom-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.riw-custom-add-grid {
  display: grid;
  grid-template-columns: 1fr 1fr 140px auto;
  gap: 6px;
}

.riw-settings-foot {
  margin-top: auto;
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

/* ---- 通用输入、按钮与辅助类 ---- */
.riw-input,
.riw-select,
.riw-textarea {
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  background: #ffffff;
  color: #0f172a;
  font-size: 12.5px;
  font-family: inherit;
  min-width: 0;
  outline: none;
}

.riw-input,
.riw-select {
  height: 34px;
  padding: 0 10px;
}

.riw-textarea {
  width: 100%;
  padding: 8px 10px;
  resize: vertical;
}

.riw-input:focus,
.riw-select:focus,
.riw-textarea:focus {
  border-color: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.14);
}

.riw-btn {
  height: 34px;
  padding: 0 13px;
  border-radius: 8px;
  border: 1px solid transparent;
  font-size: 12.5px;
  font-weight: 560;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  text-decoration: none;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.riw-btn.is-sm {
  height: 29px;
  padding: 0 10px;
  font-size: 12px;
}

.riw-btn.is-lg {
  height: 40px;
  padding: 0 18px;
  font-size: 13px;
  font-weight: 600;
}

.riw-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.riw-btn.is-primary {
  border-color: #1d4ed8;
  background: linear-gradient(180deg, #3b82f6 0%, #2563eb 100%);
  color: #ffffff;
  box-shadow: 0 4px 12px -2px rgba(37, 99, 235, 0.38), inset 0 1px 0 rgba(255, 255, 255, 0.24);
}

.riw-btn.is-primary:hover:not(:disabled) {
  filter: brightness(1.04);
  box-shadow: 0 6px 16px -2px rgba(37, 99, 235, 0.46), inset 0 1px 0 rgba(255, 255, 255, 0.3);
}

.riw-btn.is-ghost {
  background: #ffffff;
  border-color: rgba(15, 23, 42, 0.14);
  color: #1e293b;
}

.riw-btn.is-ghost:hover:not(:disabled),
.riw-btn.is-ghost.is-active {
  border-color: #2563eb;
  color: #1d4ed8;
  background: rgba(37, 99, 235, 0.05);
}

.riw-btn.is-collect-btn {
  background: rgba(14, 116, 144, 0.1);
  border-color: rgba(14, 116, 144, 0.3);
  color: #0e7490;
}

.riw-btn.is-collect-btn:hover:not(:disabled) {
  background: rgba(14, 116, 144, 0.17);
}

.riw-btn.is-sim-btn {
  background: rgba(124, 58, 237, 0.09);
  border-color: rgba(124, 58, 237, 0.26);
  color: #6d28d9;
}

.riw-btn.is-sim-btn:hover:not(:disabled) {
  background: rgba(124, 58, 237, 0.16);
}

.riw-btn.is-danger-text {
  color: #b91c1c;
}

.riw-btn.is-danger-solid {
  background: #dc2626;
  color: #ffffff;
}

.riw-link-btn {
  border: 0;
  background: transparent;
  padding: 0;
  color: #2563eb;
  font-size: 12px;
  font-weight: 560;
  cursor: pointer;
}

.riw-link-btn:hover {
  text-decoration: underline;
}

.riw-collect-log,
.riw-report-box {
  padding: 11px 13px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.riw-collect-log {
  border-color: rgba(14, 116, 144, 0.24);
  background: rgba(14, 116, 144, 0.04);
}

.riw-report-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12.5px;
}

.riw-collect-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}

.riw-collect-list li {
  display: flex;
  align-items: center;
  gap: 8px;
}

.riw-collect-list li.is-fail {
  color: #b45309;
}

.riw-report-list {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.5;
}

.riw-report-list.is-error { color: #b91c1c; }
.riw-report-list.is-warn { color: #b45309; }

.riw-extract-result {
  padding-top: 6px;
  border-top: 1px dashed rgba(15, 23, 42, 0.12);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.riw-chip,
.riw-mini-tag {
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 580;
  background: #f1f5f9;
  color: #475569;
}

.riw-chip.is-ok,
.riw-mini-tag.is-ok {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.riw-chip.is-warn,
.riw-mini-tag.is-warn {
  background: rgba(245, 158, 11, 0.15);
  color: #b45309;
}

.riw-chip.is-sim,
.riw-mini-tag.is-sim {
  background: rgba(124, 58, 237, 0.14);
  color: #6d28d9;
}

.riw-file-code {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 5px;
  background: #f1f5f9;
  color: #475569;
}

.riw-link {
  color: #2563eb;
  text-decoration: none;
}

.riw-link:hover {
  text-decoration: underline;
}

.riw-muted {
  margin: 0;
  font-size: 12px;
  color: #64748b;
}

.riw-hidden-input {
  display: none;
}

/* ---- 暗黑主题适配（通过 props.darkTheme 挂载 .riw-studio.is-dark，100% 可靠） ---- */
.riw-studio.is-dark {
  background-color: #0b1220;
  background-image:
    radial-gradient(rgba(148, 163, 184, 0.09) 1px, transparent 1px),
    linear-gradient(180deg, #0c1424 0%, #09101d 100%);
  color: #e2e8f0;
}

.riw-studio.is-dark .riw-stepper-bar,
.riw-studio.is-dark .riw-checklist-rail,
.riw-studio.is-dark .riw-sticky-footer {
  background: linear-gradient(180deg, #121c30 0%, #0f172a 100%);
  border-color: rgba(148, 163, 184, 0.14);
  box-shadow: none;
}

.riw-studio.is-dark .riw-step-num {
  background: rgba(148, 163, 184, 0.2);
  color: #cbd5e1;
}

.riw-studio.is-dark .riw-step-item.is-active .riw-step-btn {
  background: rgba(37, 99, 235, 0.2);
  border-color: rgba(96, 165, 250, 0.35);
}

.riw-studio.is-dark .riw-banner.is-error {
  background: rgba(220, 38, 38, 0.16);
  border-color: rgba(248, 113, 113, 0.34);
  color: #fecaca;
}

.riw-studio.is-dark .riw-banner.is-success {
  background: rgba(16, 185, 129, 0.16);
  border-color: rgba(52, 211, 153, 0.34);
  color: #a7f3d0;
}

.riw-studio.is-dark .riw-guide-banner {
  background: rgba(37, 99, 235, 0.15);
  border-color: rgba(96, 165, 250, 0.32);
}

.riw-studio.is-dark .riw-guide-banner.is-warn {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(251, 191, 36, 0.34);
}

.riw-studio.is-dark .riw-guide-banner.is-ready {
  background: rgba(16, 185, 129, 0.15);
  border-color: rgba(52, 211, 153, 0.34);
}

.riw-studio.is-dark .riw-guide-badge {
  color: #93c5fd;
}

.riw-studio.is-dark .riw-guide-banner.is-warn .riw-guide-badge {
  color: #fcd34d;
}

.riw-studio.is-dark .riw-guide-banner.is-ready .riw-guide-badge {
  color: #6ee7b7;
}

.riw-studio.is-dark .riw-entry-panel,
.riw-studio.is-dark .riw-item-card,
.riw-studio.is-dark .riw-accordion,
.riw-studio.is-dark .riw-release-card,
.riw-studio.is-dark .riw-subcard {
  background: #172236;
  border-color: rgba(148, 163, 184, 0.16);
  box-shadow: 0 8px 22px -10px rgba(0, 0, 0, 0.55);
}

.riw-studio.is-dark .riw-item-card:hover {
  border-color: rgba(96, 165, 250, 0.38);
}

.riw-studio.is-dark .riw-hero-card {
  background: linear-gradient(135deg, rgba(37, 99, 235, 0.2) 0%, #172236 65%);
  border-color: rgba(96, 165, 250, 0.3);
  box-shadow: 0 12px 28px -12px rgba(0, 0, 0, 0.58);
}

.riw-studio.is-dark .riw-hero-badge {
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
}

.riw-studio.is-dark .riw-milestone-card {
  background: linear-gradient(135deg, rgba(16, 185, 129, 0.22) 0%, #172236 72%);
  border-color: rgba(52, 211, 153, 0.35);
}

.riw-studio.is-dark .riw-milestone-copy strong {
  color: #6ee7b7;
}

.riw-studio.is-dark .riw-milestone-copy p {
  color: #cbd5e1;
}

.riw-studio.is-dark .riw-draft-card,
.riw-studio.is-dark .riw-inline-drawer,
.riw-studio.is-dark .riw-stat-box,
.riw-studio.is-dark .riw-report-box,
.riw-studio.is-dark .riw-custom-item {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(148, 163, 184, 0.15);
}

.riw-studio.is-dark .riw-inline-drawer.is-sim-drawer {
  background: rgba(124, 58, 237, 0.14);
  border-color: rgba(167, 139, 250, 0.28);
}

.riw-studio.is-dark .riw-sim-notice {
  color: #ddd6fe;
}

.riw-studio.is-dark .riw-blocker-box {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(251, 191, 36, 0.32);
  color: #fde68a;
}

.riw-studio.is-dark .riw-progress-track,
.riw-studio.is-dark .riw-mini-bar {
  background: rgba(148, 163, 184, 0.22);
}

.riw-studio.is-dark .riw-step-text strong,
.riw-studio.is-dark .riw-hero-head h3,
.riw-studio.is-dark .riw-panel-head h4,
.riw-studio.is-dark .riw-group-header h4,
.riw-studio.is-dark .riw-item-title,
.riw-studio.is-dark .riw-guide-copy strong,
.riw-studio.is-dark .riw-release-head h4,
.riw-studio.is-dark .riw-stat-box strong,
.riw-studio.is-dark .riw-rail-title-row strong,
.riw-studio.is-dark .riw-rail-progress-text strong,
.riw-studio.is-dark .riw-settings-head h3 {
  color: #f8fafc;
}

.riw-studio.is-dark .riw-input,
.riw-studio.is-dark .riw-select,
.riw-studio.is-dark .riw-textarea,
.riw-studio.is-dark .riw-btn.is-ghost,
.riw-studio.is-dark .riw-example-chip {
  background: #0f172a;
  border-color: rgba(148, 163, 184, 0.24);
  color: #e2e8f0;
}

.riw-studio.is-dark .riw-btn.is-ghost:hover:not(:disabled),
.riw-studio.is-dark .riw-btn.is-ghost.is-active,
.riw-studio.is-dark .riw-example-chip:hover {
  border-color: rgba(96, 165, 250, 0.5);
  background: #1e293b;
  color: #93c5fd;
}

.riw-studio.is-dark .riw-btn.is-collect-btn {
  background: rgba(14, 165, 233, 0.16);
  border-color: rgba(56, 189, 248, 0.34);
  color: #7dd3fc;
}

.riw-studio.is-dark .riw-btn.is-sim-btn {
  background: rgba(139, 92, 246, 0.18);
  border-color: rgba(167, 139, 250, 0.34);
  color: #ddd6fe;
}

.riw-studio.is-dark .riw-rail-item-btn {
  color: #cbd5e1;
}

.riw-studio.is-dark .riw-rail-item-btn:hover,
.riw-studio.is-dark .riw-step-btn:hover:not(:disabled),
.riw-studio.is-dark .riw-accordion-head:hover {
  background: rgba(255, 255, 255, 0.06);
}

.riw-studio.is-dark .riw-file-code,
.riw-studio.is-dark .riw-domain-chip,
.riw-studio.is-dark .riw-count-pill,
.riw-studio.is-dark .riw-mini-tag,
.riw-studio.is-dark .riw-chip {
  background: rgba(255, 255, 255, 0.08);
  color: #cbd5e1;
}

.riw-studio.is-dark .riw-chip.is-ok,
.riw-studio.is-dark .riw-mini-tag.is-ok,
.riw-studio.is-dark .riw-status-pill.is-ready {
  background: rgba(16, 185, 129, 0.18);
  color: #6ee7b7;
}

.riw-studio.is-dark .riw-chip.is-warn,
.riw-studio.is-dark .riw-mini-tag.is-warn,
.riw-studio.is-dark .riw-status-pill.is-partial {
  background: rgba(245, 158, 11, 0.2);
  color: #fcd34d;
}

.riw-studio.is-dark .riw-chip.is-sim,
.riw-studio.is-dark .riw-mini-tag.is-sim,
.riw-studio.is-dark .riw-status-pill.is-sim {
  background: rgba(139, 92, 246, 0.22);
  color: #ddd6fe;
}

.riw-studio.is-dark .riw-status-pill.is-missing {
  background: rgba(239, 68, 68, 0.2);
  color: #fca5a5;
}

.riw-studio.is-dark .riw-link,
.riw-studio.is-dark .riw-link-btn,
.riw-studio.is-dark .riw-accordion-arrow {
  color: #60a5fa;
}

.riw-studio.is-dark .riw-muted,
.riw-studio.is-dark .riw-item-desc,
.riw-studio.is-dark .riw-guide-copy p,
.riw-studio.is-dark .riw-footer-status,
.riw-studio.is-dark .riw-checkbox-inline,
.riw-studio.is-dark .riw-form-grid label,
.riw-studio.is-dark .riw-step-text small {
  color: #94a3b8;
}
</style>
