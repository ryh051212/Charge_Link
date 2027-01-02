import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { prepareSavedPlan } from '../models/restorePlan.js'
import { evaluateSiteSelectionPoint, fetchDistrictBuildableOverview, fetchSiteSelectionScenario } from '../../map/api/mapData.js'
import { applyLiveTrafficToSitingData, scaleTravelMinutesMap } from '../../service/models/liveClock.js'
import { DEFAULT_HIGH_DEMAND_PERCENTILE } from '../../service/models/twoStepAccess.js'
import { pointInPolygonRings } from '../../map/models/hexGrid.js'
import { getGridChargingStartsByPeriod } from '../../map/models/gridDemand.js'
import {
  buildCandidateImpactSummary,
  buildComparisonPlans,
  buildDistrictAllZone,
  buildDistrictDemandServiceGap,
  buildGridDemandValueMap,
  buildSiteExportPayload,
  attachStationReliability,
  compareSitingSolvers,
  computeGapReductionPer10kWan,
  computeSiteTwoStepAccess,
  computeStationConfigMetrics,
  DEFAULT_SITE_STATION_CLEARANCE_M,
  DEFAULT_SITING_MODE,
  DISTRICT_ALL_ZONE_ID,
  enrichCandidatesWithPlanningSignals,
  estimateCandidateCapexBreakdown,
  estimateCandidateSitingResources,
  evaluateCandidateVerification,
  evaluateSitePlan,
  findJumpTargetCandidate,
  findNearbyParkingCarriers,
  FIXED_SITE_TRAVEL_LIMIT_MIN,
  rankOptimalCandidates,
  solveConstrainedGreedyMaxCoverage,
  STATION_TIER_OPTIONS,
} from '../models/siteSelection.js'
import { DEFAULT_TYPICAL_HARD_CONSTRAINTS } from '../models/siteConstants.js'
import {
  buildAnnualizedSocialCostCurve,
  buildConstraintBeforeAfterSummary,
} from '../models/siteEconomics.js'
import {
  abortStationTravel,
  buildOptimizeSitingPayload,
  fetchStationTravel,
  mergeRemoteOptimizeResult,
  solveOptimizeSitingRemote,
} from '../api/sitingApi.js'
import {
  fetchCollabSiteSuggestions,
  updateSiteSuggestionProgress,
} from '../api/publicReflowApi.js'
import {
  resolveDefaultPriorityGapFocus,
} from '../models/siteActionVerdict.js'
import {
  buildSiteDecisionImpact,
  buildSitePostConstructionImpact,
  computeLocalHexImpact,
  computePlanInvestment,
  computePlanStationRelief,
  computeSpatialCoverageAndEquity,
  DEFAULT_FINANCE_ASSUMPTIONS,
  evaluatePlanAcrossScenarios,
  PLAN_FINANCE_SCENARIOS,
  selectVisibleReliefStations,
} from '../models/sitePostImpact.js'
import {
  buildFinancePatchFromSurvey,
  extractPendingEpcSurveys,
  matchCandidatePlotSurvey,
} from '../models/fieldSurveyReflow.js'
import { fetchCollabSurveys } from '../../auth/api/errorReportsApi.js'

export function useSiteWorkspace({
  activeTab, authState, dayType, timePeriod, changeTimePeriod, selectTab,
  availableRegions, activeRegionId, activeRegionMeta, regionEpoch, regionRevision,
  handleSelectRegion, loadAvailableRegions, serviceMapContext, gridPanelContext, demandMapRef,
  liveTrafficVisible, liveTrafficFactor, liveTrafficFactorInfo, reliability,
  allPeriodBaseline = null,
}) {
  const isAllPeriodLocked = computed(() => Boolean(allPeriodBaseline?.allPeriodMode?.value))
  const effectiveSiteTrafficFactor = computed(() => (isAllPeriodLocked.value ? 1 : liveTrafficFactor.value))
  const allPeriodJensenSensitivity = computed(() => (
    isAllPeriodLocked.value ? (allPeriodBaseline?.jensenSensitivity?.value ?? null) : null
  ))
  // ==================== 新增选址模块状态（全区供需缺口诊断 → 空白地址发现 → 仿 Atlas 风电缓冲区扫查） ====================
  const siteLeftIslandOpen = ref(true)
  const siteLayerState = ref({
    showDemandHex: false,
    showSubstations: true,
    stationsVisible: false,
    poiVisible: false,
    enabledPoiCategories: [],
  })
  const siteRailLayerState = computed(() => ({
    ...siteLayerState.value,
    showRoads: liveTrafficVisible.value,
    showSiteSuggestions: siteSuggestionsVisible.value,
  }))
  const rawSiteScenarioData = shallowRef(null)
  const siteTrafficData = computed(() => applyLiveTrafficToSitingData(
    rawSiteScenarioData.value,
    effectiveSiteTrafficFactor.value,
    FIXED_SITE_TRAVEL_LIMIT_MIN,
  ))
  const siteLoading = ref(false)
  const siteError = ref('')
  const siteActiveZoneId = ref(DISTRICT_ALL_ZONE_ID)
  const siteMaxStations = ref(2)
  const siteChecklistByCandidateId = ref({})
  const siteActivePlanKey = ref('')
  // 用户主动加入「当前方案」的站点 ID 列表（高亮暂存、支持多站自由增删，不自动保存，由用户主动点击方案库保存）
  const siteStagedCandidateIds = ref([])
  const siteSelectedCandidateId = ref('')
  const siteDrawerOpen = ref(false)
  const siteInspectedImpact = ref(null)
  const site3dPreviewOpen = ref(false)
  const sitePlansModalOpen = ref(false)
  // 市民建站建议（民意参考层）：仅在用户打开图层开关时按需拉取，进度保存走 PC 管理员接口
  const siteSuggestionsVisible = ref(false)
  const siteSuggestionsPayload = shallowRef(null)
  const selectedSiteSuggestionId = ref(null)
  const siteSuggestionsLoading = ref(false)
  const siteSuggestionsError = ref('')
  const siteSuggestionSaving = ref(false)
  const siteSuggestionSaveError = ref('')
  let siteSuggestionsController = null
  let siteSuggestionSaveController = null
  const selectedSiteSuggestion = computed(() => {
    const items = siteSuggestionsPayload.value?.items
    const targetId = selectedSiteSuggestionId.value
    if (!Array.isArray(items) || targetId == null) return null
    return items.find(item => String(item?.id) === String(targetId)) || null
  })

  const sitePlansInitialTab = ref('plans')

  function openPlansOrImportModal(initialTab = 'plans') {
    sitePlansInitialTab.value = initialTab === 'region-import' ? 'region-import' : 'plans'
    if (sitePlansInitialTab.value === 'plans' && activeTab.value !== 'sites') {
      selectTab('sites')
    }
    sitePlansModalOpen.value = true
  }

  // N6/N7 外业踏勘记录：仅在登录且进入「新增选址」时按需拉取一次，404/关闭态静默降级为空数组，不建立 SSE
  const siteCollabSurveys = ref([])
  const sitePromotedEpcSurveyIds = ref([])
  const siteNeedsCollabSurveys = computed(() => authState.value === 'authenticated' && activeTab.value === 'sites')
  watch([siteNeedsCollabSurveys, regionEpoch], async ([needed], _, onCleanup) => {
    if (!needed) {
      siteCollabSurveys.value = []
      return
    }
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      const result = await fetchCollabSurveys({ limit: 100, offset: 0, signal: controller.signal })
      if (controller.signal.aborted) return
      siteCollabSurveys.value = Array.isArray(result?.items) ? result.items : []
    } catch (err) {
      if (controller.signal.aborted) return
      if (err?.status !== 404) console.warn('[ChargeLink] 选址踏勘记录读取失败', err)
      siteCollabSurveys.value = []
    }
  }, { immediate: true })

  const siteDrawerRef = ref(null)
  const sitePickMode = ref(false)
  const siteSearchRadiusM = ref(1000)
  const siteStationClearanceM = ref(DEFAULT_SITE_STATION_CLEARANCE_M)
  const siteMaxLandPricePerM2 = ref(null)
  const siteStationConfig = ref(computeStationConfigMetrics({ tier: 'standard', gunCount: 10, gunPowerKw: 120 }))
  // 默认启用「典型硬约束情景」（预算 ≤300 万 / 配变 ≤1600 kVA / 排队 ≤8 分 + 默认空间红线），支持切回不限或自定义
  const siteMaxBudgetWan = ref(DEFAULT_TYPICAL_HARD_CONSTRAINTS.maxBudgetWan)
  const siteMaxTransformerKva = ref(DEFAULT_TYPICAL_HARD_CONSTRAINTS.maxTotalTransformerKva)
  const siteMaxQueueMinutes = ref(DEFAULT_TYPICAL_HARD_CONSTRAINTS.maxQueueMinutes)
  // 年化综合社会成本可选网损估算开关（默认关闭：暂缺真实配电网拓扑时不伪造精确潮流）
  const siteIncludeOptionalGridLoss = ref(false)
  function handleToggleOptionalGridLoss(nextVal) {
    siteIncludeOptionalGridLoss.value = typeof nextVal === 'boolean' ? nextVal : !siteIncludeOptionalGridLoss.value
  }
  // CL-RFC-17 供需闭环核心口径：默认采用 E2SFCA 供需能力缺口（capacity_gap），保留仅车程与可靠度对照；高需门槛默认 P75；快慢充视角默认综合
  const siteSitingMode = ref(DEFAULT_SITING_MODE)
  const siteHighDemandPercentile = ref(DEFAULT_HIGH_DEMAND_PERCENTILE)
  const siteAccessChannel = ref('combined')
  function handleChangeSiteSitingMode(nextMode) {
    siteSitingMode.value = nextMode === 'geometry_reliability' ? 'geometry_reliability' : 'capacity_gap'
  }
  function handleChangeSiteHighDemandPercentile(nextPercentile) {
    const val = Number(nextPercentile)
    if (Number.isFinite(val) && val >= 0.25 && val <= 0.95) {
      siteHighDemandPercentile.value = val
    }
  }
  function handleChangeSiteAccessChannel(nextChannel) {
    siteAccessChannel.value = nextChannel === 'dc' || nextChannel === 'ac' ? nextChannel : 'combined'
  }
  // 新增选址用地商业模式（coop: 合作分成 | lease: 年租金 | buy: 自建购地）与主地图建前/建后卷帘对比开关
  const siteLandMode = ref('coop')
  // D3-A 可调财务投决假设（净服务费、折现率、利用率情景、增容附加、运维留存等）
  const siteFinanceAssumptions = ref({ ...DEFAULT_FINANCE_ASSUMPTIONS })
  function handleUpdateSiteFinanceAssumptions(nextAssumptions) {
    siteFinanceAssumptions.value = {
      ...DEFAULT_FINANCE_ASSUMPTIONS,
      ...(nextAssumptions && typeof nextAssumptions === 'object' ? nextAssumptions : {}),
    }
  }
  function handleResetSiteFinanceAssumptions() {
    siteFinanceAssumptions.value = { ...DEFAULT_FINANCE_ASSUMPTIONS }
  }
  const siteCurtainOpen = ref(false)
  let sitePanelsBeforeCurtain = { left: true, right: true }
  const siteActiveGapTierFilter = ref('all')
  const siteActiveBlankSpotGridId = ref('')
  const pendingSitingJump = ref(null)
  const siteBufferFitKey = ref('')
  const sitePickOperation = ref('')
  const sitePickingLoading = computed(() => Boolean(sitePickOperation.value))
  const sitePickError = ref('')
  const sitePickHint = ref('')
  const sitePendingPickCoords = ref(null)
  const siteSelectedContourRegion = ref(null)
  const siteContourViewMode = ref('vector') // 默认规划底图（仿 Atlas 清爽底图），支持按需切 satellite / terrain3d
  const siteBufferZone = ref(null) // 第一步生成的探索缓冲区（暖橙圆环 + 蓝色可建空地，不自动固定站点）
  const siteCustomCandidates = ref([]) // 第二步用户在蓝色可建空地内亲手落点的新增站点 P1
  const siteCustomTravelById = ref({})
  const siteScenarioKey = computed(() => `${dayType.value}_${timePeriod.value}`)
  const siteStationTravel = shallowRef(null)
  const siteTravelStatus = ref('')
  const siteReliabilityNotice = computed(() => {
    if (reliability.status.value === 'loading') return '核对设备历史中'
    if (reliability.status.value === 'error') return '历史缺失，仅计盲区'
    return siteTravelStatus.value
  })
  const longReliabilityById = computed((previous) => {
    const factors = {}
    // 兼容 Lane B 双轨可靠性：若 useStationReliability 暴露了 longReliabilityFactors（含人工/CSV 标定），优先消费；
    // 未提供时回退到原有实时工单 scores 计算，保持两路解耦。
    const laneB = reliability.longReliabilityFactors
    const laneBValue = laneB && typeof laneB === 'object' && 'value' in laneB ? laneB.value : laneB
    const laneBFactors = laneBValue?.factorsById && typeof laneBValue.factorsById === 'object'
      ? laneBValue.factorsById
      : (laneBValue && typeof laneBValue === 'object' && !('factorsById' in laneBValue) ? laneBValue : null)
    if (laneBFactors) {
      for (const [id, factor] of Object.entries(laneBFactors)) {
        if (Number.isFinite(factor) && factor < 1) factors[id] = factor
      }
    } else {
      for (const [id, score] of Object.entries(reliability.scores.value)) {
        if (Number.isFinite(score.longFactor) && score.longFactor < 1) factors[id] = score.longFactor
      }
    }
    // 短期封锁不会改变规划系数，避免为此反复取消并重发求解请求。
    return JSON.stringify(factors) === JSON.stringify(previous) ? previous : factors
  })
  const siteHasLongDiscount = computed(() => Object.keys(longReliabilityById.value).length > 0)
  const siteNeedsRoutes = computed(() => authState.value === 'authenticated'
    && activeTab.value === 'sites'
    && !isAllPeriodLocked.value
    && (siteSitingMode.value === 'capacity_gap' || siteHasLongDiscount.value))

  watch([siteNeedsRoutes, activeRegionId, regionEpoch, siteScenarioKey], async ([needed, region, epoch, scenario], _, onCleanup) => {
    siteStationTravel.value = null
    siteTravelStatus.value = ''
    if (!needed) return
    const controller = new AbortController()
    onCleanup(() => {
      controller.abort()
      const sameContext = authState.value === 'authenticated'
        && activeRegionId.value === region
        && regionEpoch.value === epoch
        && siteScenarioKey.value === scenario
      if (!sameContext) abortStationTravel(region, scenario, { epoch })
    })
    siteTravelStatus.value = siteSitingMode.value === 'capacity_gap' ? '同步路网供需矩阵中' : '核对备用站车程中'
    try {
      const routes = await fetchStationTravel(region, scenario, controller.signal, { epoch })
      if (controller.signal.aborted) return
      siteStationTravel.value = routes
      siteTravelStatus.value = ''
    } catch {
      if (!controller.signal.aborted) {
        siteTravelStatus.value = siteSitingMode.value === 'capacity_gap'
          ? '路网矩阵缺失，暂按车程口径对照'
          : '车程缺失，仅计盲区'
      }
    }
  }, { immediate: true })

  const siteScenarioData = computed(() => attachStationReliability(
    siteTrafficData.value, siteStationTravel.value, longReliabilityById.value,
  ))
  const planFinanceRoutes = shallowRef(null)
  const planFinanceRetry = ref(0)
  const siteScenarioCache = new Map()
  const siteMapMode = ref('demand_gap')
  const siteDistrictBuildable = ref(null)
  const siteDistrictBuildableLoading = ref(false)
  const siteDistrictBuildableError = ref('')
  let siteFetchController = null
  let siteFetchSeq = 0
  let restoredScenario = null
  let sitePickController = null
  let siteDistrictBuildableController = null

  const DAY_LABEL_MAP = { weekday: '工作日', weekend: '周末' }
  const PERIOD_LABEL_MAP = {
    early_morning: '凌晨',
    morning: '上午',
    afternoon: '下午',
    night: '夜间',
  }

  const siteScenarioTag = computed(() => (
    `${DAY_LABEL_MAP[dayType.value] || '工作日'} · ${PERIOD_LABEL_MAP[timePeriod.value] || '上午'}`
  ))

  const siteScenarioSummary = computed(() => (
    `${DAY_LABEL_MAP[dayType.value] || '工作日'}${PERIOD_LABEL_MAP[timePeriod.value] || '上午'}`
  ))

  const siteInternalZones = computed(() => (siteScenarioData.value?.zones || []))

  const siteZonesList = computed(() => {
    if (!siteScenarioData.value) return []
    const list = [...siteInternalZones.value]
    const allZone = buildDistrictAllZone(siteScenarioData.value)
    if (allZone) list.push(allZone)
    return list
  })

  const siteActiveZone = computed(() => (
    siteScenarioData.value ? buildDistrictAllZone(siteScenarioData.value) : null
  ))

  const siteAnalysis = computed(() => gridPanelContext.value?.siteAnalysis || null)

  // 共享双通道 E2SFCA 供需对齐引擎快照（与需求页、服务页复用同一套真源）：全时段综合态下直接消费路径 B 预聚合真源
  const siteTwoStepAccess = computed(() => {
    if (isAllPeriodLocked.value && allPeriodBaseline?.twoStepAccess?.value) {
      return allPeriodBaseline.twoStepAccess.value
    }
    return computeSiteTwoStepAccess({
      demandSnapshot: siteAnalysis.value?.demandSnapshot || null,
      stations: serviceMapContext.value?.stations || [],
      stationMinutesByGrid: siteStationTravel.value,
      dayType: dayType.value,
      timePeriod: timePeriod.value,
      reliabilityById: longReliabilityById.value,
      trafficFactor: effectiveSiteTrafficFactor.value,
      highDemandPercentile: siteHighDemandPercentile.value,
      channel: siteAccessChannel.value,
    })
  })

  const siteGapAnalysis = computed(() => {
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    if (!data || !zone) return null
    const hexFeatures = siteAnalysis.value?.hexGrid?.features || []
    const hexFeaturesById = new Map()
    for (const feat of hexFeatures) {
      const gid = feat?.properties?.gridId
      if (gid) hexFeaturesById.set(String(gid), feat)
    }
    return buildDistrictDemandServiceGap({
      gridIds: zone.gridIds || [],
      gridBaselines: data.gridBaselines || {},
      demandSnapshot: siteAnalysis.value?.demandSnapshot || null,
      hexFeaturesById,
      twoStepAccess: siteTwoStepAccess.value,
    })
  })

  const siteBufferCandidate = computed(() => siteBufferZone.value || null)

  const savedPresetConfigs = shallowRef(new Map())
  const siteZoneCandidatesBase = computed(() => {
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    if (!data || !zone) return []
    const preset = (data.candidates || []).map(candidate => {
      const config = savedPresetConfigs.value.get(candidate.id)
      return config ? { ...candidate, stationConfig: config } : candidate
    })
    const custom = siteCustomCandidates.value
    return enrichCandidatesWithPlanningSignals({
      candidates: [...custom, ...preset],
      demandSnapshot: siteAnalysis.value?.demandSnapshot || null,
      gridBaselines: data.gridBaselines || {},
      checklistByCandidateId: siteChecklistByCandidateId.value,
      zoneGridIds: zone.gridIds || [],
      twoStepAccess: siteTwoStepAccess.value,
      substations: serviceMapContext.value?.substationsGeojson || [],
    })
  })

  const siteHasSavedRange = computed(() => Boolean(siteBufferZone.value || siteCustomCandidates.value.length > 0))

  const siteMergedTravelMinutes = computed(() => {
    const baseTravel = (isAllPeriodLocked.value && allPeriodBaseline?.candidateTravelMinutes?.value)
      ? allPeriodBaseline.candidateTravelMinutes.value
      : (siteScenarioData.value?.candidateTravelMinutes || {})
    return {
      ...baseTravel,
      ...Object.fromEntries(
        Object.entries(siteCustomTravelById.value)
          .filter(([, result]) => isAllPeriodLocked.value || result.scenarioKey === siteScenarioKey.value)
          .map(([id, result]) => [id, scaleTravelMinutesMap(result.minutes, effectiveSiteTrafficFactor.value)]),
      ),
    }
  })

  const siteDemandByGridId = computed(() => {
    const zone = siteActiveZone.value
    if (!zone) return {}
    if (isAllPeriodLocked.value && siteTwoStepAccess.value?.gridById instanceof Map) {
      const lockedMap = {}
      const channel = siteSitingMode.value === 'capacity_gap' ? siteAccessChannel.value : 'combined'
      for (const gid of zone.gridIds || []) {
        const g = siteTwoStepAccess.value.gridById.get(String(gid))
        if (!g || g.gClass === 'G0') {
          lockedMap[gid] = null
        } else if (channel === 'dc') {
          lockedMap[gid] = g.dcDemandVehicles ?? null
        } else if (channel === 'ac') {
          lockedMap[gid] = g.acDemandVehicles ?? null
        } else {
          lockedMap[gid] = g.demandVehicles ?? null
        }
      }
      return lockedMap
    }
    const channel = siteSitingMode.value === 'capacity_gap' ? siteAccessChannel.value : 'combined'
    return buildGridDemandValueMap(zone.gridIds, siteAnalysis.value?.demandSnapshot || null, { channel })
  })

  const siteCandidateResources = computed(() => {
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    if (!data || !zone) return {}
    const substations = serviceMapContext.value?.substationsGeojson || []
    const map = {}
    for (const cand of siteZoneCandidatesBase.value) {
      map[cand.id] = estimateCandidateSitingResources({
        candidate: cand,
        stationConfig: siteStationConfig.value,
        landMode: siteLandMode.value,
        substations,
        zoneGridIds: zone.gridIds,
        gridBaselines: data.gridBaselines,
        demandByGridId: siteDemandByGridId.value,
        candidateTravelMinutes: siteMergedTravelMinutes.value,
        travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
        dayType: dayType.value,
        timePeriod: timePeriod.value,
      })
    }
    return map
  })

  const siteOptimalRanking = computed(() => {
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    if (!data || !zone) return { ranked: [], bestCandidateId: null, bestReason: '' }
    return rankOptimalCandidates({
      zoneGridIds: zone.gridIds,
      candidates: siteZoneCandidatesBase.value,
      checklistByCandidateId: siteChecklistByCandidateId.value,
      gridBaselines: data.gridBaselines,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      demandByGridId: siteDemandByGridId.value,
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
      sitingMode: siteSitingMode.value,
      twoStepAccess: siteTwoStepAccess.value,
      resourceByCandidateId: siteCandidateResources.value,
    })
  })

  const siteZoneCandidates = computed(() => {
    const gains = new Map()
    for (const { candidate, eligible, evaluation } of siteOptimalRanking.value.ranked) {
      if (!eligible || !siteMergedTravelMinutes.value[candidate.id]) continue
      const { blindGain, capacityGapGain = 0, replacementGain } = evaluation.coverage
      gains.set(candidate.id, {
        mode: evaluation.sitingMode,
        blindGain,
        capacityGapGain,
        replacementGain,
        unit: evaluation.demandUnitLabel,
      })
    }
    const robustnessById = isAllPeriodLocked.value ? (allPeriodBaseline?.candidateRobustnessById?.value || {}) : {}
    return siteZoneCandidatesBase.value.map(candidate => {
      const res = siteCandidateResources.value[candidate.id]
      const g = gains.get(candidate.id)
      const totalGain = g ? (g.blindGain + (g.capacityGapGain || 0) + g.replacementGain) : null
      const rob = robustnessById[candidate.id] || null
      return {
        ...candidate,
        serviceCapacityVehicles: res?.serviceCapacityVehicles ?? null,
        dcServiceCapacityVehicles: res?.dcServiceCapacityVehicles ?? null,
        acServiceCapacityVehicles: res?.acServiceCapacityVehicles ?? null,
        capacityPending: Boolean(res?.capacityPending),
        gapPer10kWan: computeGapReductionPer10kWan(totalGain, res?.capexWan ?? null),
        gains: g,
        robustnessStatus: rob?.status ?? null,
        robustnessLabel: rob?.label ?? '',
        maxRegretPeakPct: rob?.maxRegretPeakPct ?? null,
        pRobustPass: rob?.pRobustPass ?? null,
      }
    })
  })

  const siteSolverConstraints = computed(() => ({
    maxBudgetWan: siteMaxBudgetWan.value,
    maxTotalTransformerKva: siteMaxTransformerKva.value,
    maxQueueMinutes: siteMaxQueueMinutes.value,
  }))

  const siteOptimizeLocalBundle = computed(() => {
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    if (!data || !zone) return null
    return compareSitingSolvers({
      zoneGridIds: zone.gridIds,
      candidates: siteZoneCandidates.value,
      checklistByCandidateId: siteChecklistByCandidateId.value,
      gridBaselines: data.gridBaselines,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      demandByGridId: siteDemandByGridId.value,
      maxStations: siteMaxStations.value,
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
      constraints: siteSolverConstraints.value,
      resourceByCandidateId: siteCandidateResources.value,
      includeExact: true,
      sitingMode: siteSitingMode.value,
      twoStepAccess: siteTwoStepAccess.value,
    })
  })

  // 后端 POST /api/siting/optimize 求解结果（本地计算 0ms 瞬时预览，后端返回带约束贪心 + 精确分支定界对照后自动接管）
  const siteRemoteOptimizeBundle = ref(null)
  let greedySitingController = null

  async function syncGreedySitingWithBackend(localSnapshot) {
    greedySitingController?.abort()
    greedySitingController = null
    siteRemoteOptimizeBundle.value = null

    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    if (!data || !zone || !localSnapshot) return
    // 等权网格仅为本地空间展示，不能当作固定需求提交给后端。
    if (localSnapshot.greedy.evaluation.demandBasis === 'grid_count_fallback') return

    const controller = new AbortController()
    greedySitingController = controller
    try {
      const payload = buildOptimizeSitingPayload({
        zoneGridIds: zone.gridIds,
        candidates: siteZoneCandidates.value,
        checklistByCandidateId: siteChecklistByCandidateId.value,
        gridBaselines: data.gridBaselines,
        candidateTravelMinutes: siteMergedTravelMinutes.value,
        demandByGridId: siteDemandByGridId.value,
        maxStations: siteMaxStations.value,
        travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
        constraints: siteSolverConstraints.value,
        resourceByCandidateId: siteCandidateResources.value,
        includeExactComparison: true,
        sitingMode: siteSitingMode.value,
        twoStepAccess: siteTwoStepAccess.value,
        baselineMode: isAllPeriodLocked.value ? 'all_period_per_scenario' : 'single_scenario',
      })
      const remote = await solveOptimizeSitingRemote(payload, { signal: controller.signal })
      if (controller.signal.aborted) return
      const merged = mergeRemoteOptimizeResult(localSnapshot, remote)
      // 用后端最终选中的候选集合按同一有限容量口径同步评估对象，确保页面结果与后端限额一致
      if (merged?.greedy) {
        merged.greedy = {
          ...merged.greedy,
          evaluation: evaluateSitePlan({
            zoneGridIds: zone.gridIds,
            gridBaselines: data.gridBaselines,
            candidateTravelMinutes: siteMergedTravelMinutes.value,
            demandByGridId: siteDemandByGridId.value,
            selectedCandidateIds: merged.greedy.selectedIds,
            travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
            sitingMode: siteSitingMode.value,
            twoStepAccess: siteTwoStepAccess.value,
            resourceByCandidateId: siteCandidateResources.value,
            candidates: siteZoneCandidates.value,
          }),
        }
      }
      siteRemoteOptimizeBundle.value = merged
    } catch (error) {
      if (error?.name === 'AbortError') return
      // 后端离线时静默保留本地求解结果，不阻塞页面交互
    }
  }

  watch(
    [siteOptimizeLocalBundle, authState],
    ([nextLocal, state]) => {
      void syncGreedySitingWithBackend(state === 'authenticated' ? nextLocal : null)
    },
    { immediate: true },
  )

  const siteOptimizeBundle = computed(() => siteRemoteOptimizeBundle.value || siteOptimizeLocalBundle.value)
  const siteGreedyResult = computed(() => siteOptimizeBundle.value?.greedy || null)
  const siteExactResult = computed(() => siteOptimizeBundle.value?.exact || null)
  const siteSolverComparison = computed(() => siteOptimizeBundle.value?.comparison || null)
  const siteRejectedCandidates = computed(() => siteOptimizeBundle.value?.rejectedCandidates || [])

  // 约束前（无硬约束基线）本地快算，与当前约束后结果做「站数 / 覆盖率 / 淘汰原因」简洁对照
  const siteUnconstrainedGreedy = computed(() => {
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    if (!data || !zone) return null
    return solveConstrainedGreedyMaxCoverage({
      zoneGridIds: zone.gridIds,
      candidates: siteZoneCandidates.value,
      checklistByCandidateId: siteChecklistByCandidateId.value,
      gridBaselines: data.gridBaselines,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      demandByGridId: siteDemandByGridId.value,
      maxStations: siteMaxStations.value,
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
      constraints: null,
      resourceByCandidateId: siteCandidateResources.value,
      sitingMode: siteSitingMode.value,
      twoStepAccess: siteTwoStepAccess.value,
    })
  })

  const siteConstraintComparison = computed(() => {
    if (!siteGreedyResult.value && !siteUnconstrainedGreedy.value) return null
    return buildConstraintBeforeAfterSummary({
      unconstrainedResult: siteUnconstrainedGreedy.value,
      constrainedResult: siteGreedyResult.value,
      constraints: siteSolverConstraints.value,
      candidates: siteZoneCandidates.value,
      checklistByCandidateId: siteChecklistByCandidateId.value,
    })
  })

  // 按推荐站数 N 变化的「年化综合社会成本（万元/年）」权衡曲线（N = 0..maxN）
  const siteAnnualizedSocialCostCurve = computed(() => {
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    if (!data || !zone) return null
    const rankedList = (siteOptimalRanking.value?.ranked || [])
      .filter(item => item?.eligible && item?.candidate)
      .map(item => item.candidate)
    const rejectedSet = new Set((siteRejectedCandidates.value || []).map(r => String(r.candidateId)))
    const eligibleOrdered = rankedList.filter(c => !rejectedSet.has(String(c.id)))
    const greedyIds = siteGreedyResult.value?.selectedIds || []
    const byId = new Map(eligibleOrdered.map(c => [String(c.id), c]))
    const orderedCandidates = [
      ...greedyIds.map(id => byId.get(String(id))).filter(Boolean),
      ...eligibleOrdered.filter(c => !greedyIds.includes(c.id)),
    ]
    const discountRate = (Number(siteFinanceAssumptions.value?.discountRatePct) || 8) / 100
    return buildAnnualizedSocialCostCurve({
      orderedCandidates,
      zoneGridIds: zone.gridIds,
      gridBaselines: data.gridBaselines,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      demandByGridId: siteDemandByGridId.value,
      stationConfig: siteStationConfig.value,
      landMode: siteLandMode.value,
      substations: serviceMapContext.value?.substationsGeojson || [],
      resourceByCandidateId: siteCandidateResources.value,
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
      maxN: Math.max(4, Math.min(6, siteMaxStations.value + 3)),
      includeOptionalGridLoss: siteIncludeOptionalGridLoss.value,
      params: { discountRate },
    })
  })

  const siteComparisonPlans = computed(() => {
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    if (!data || !zone) return []
    return buildComparisonPlans({
      zoneGridIds: zone.gridIds,
      candidates: siteZoneCandidates.value,
      checklistByCandidateId: siteChecklistByCandidateId.value,
      gridBaselines: data.gridBaselines,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      demandByGridId: siteDemandByGridId.value,
      greedyResult: siteGreedyResult.value,
      exactResult: siteExactResult.value,
      stagedCandidateIds: siteStagedCandidateIds.value,
      maxStations: siteMaxStations.value,
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
      sitingMode: siteSitingMode.value,
      twoStepAccess: siteTwoStepAccess.value,
      resourceByCandidateId: siteCandidateResources.value,
    })
  })

  const siteStagedCandidates = computed(() => {
    const byId = new Map(siteZoneCandidates.value.map(c => [c.id, c]))
    return siteStagedCandidateIds.value.map(id => byId.get(id)).filter(Boolean)
  })

  const siteStagedLabels = computed(() => siteStagedCandidates.value.map(c => c.code || c.id))

  // 默认聚焦缺口最大的 G1/G2 格及其可达推荐候选点（避免初始落到 G3 远郊 S02/H068）
  const siteDefaultPriorityFocus = computed(() => resolveDefaultPriorityGapFocus({
    twoStepAccess: siteTwoStepAccess.value,
    gapAnalysis: siteGapAnalysis.value,
    candidates: siteZoneCandidates.value,
    travelMinutesMap: siteMergedTravelMinutes.value,
    limitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
  }))

  const siteActivePlan = computed(() => {
    const plans = siteComparisonPlans.value
    if (plans.length === 0) return null
    const matched = plans.find(p => p.key === siteActivePlanKey.value)
    if (matched) return matched
    const preferredCandId = siteDefaultPriorityFocus.value.candidateId
    if (preferredCandId) {
      const preferredPlan = plans.find(p => p.key === `only_${preferredCandId}` && !p.hasExcluded)
      if (preferredPlan) return preferredPlan
    }
    const firstEligibleSingle = plans.find(p => p.key !== 'baseline' && !p.hasExcluded)
    return firstEligibleSingle || plans[1] || plans[0]
  })

  const sitePlanCandidates = computed(() => (
    (siteActivePlan.value?.selectedIds || [])
      .map(id => siteZoneCandidates.value.find(candidate => candidate.id === id))
      .filter(Boolean)
  ))

  function syncSiteLayerStateFromMap() {
    const next = demandMapRef.value?.getSiteLayerState?.()
    if (next) {
      siteLayerState.value = next
    }
  }

  function handleToggleSiteDemandHex() {
    demandMapRef.value?.toggleSiteDemandHex?.()
    syncSiteLayerStateFromMap()
  }

  function handleToggleSiteSubstations() {
    demandMapRef.value?.toggleSiteSubstations?.()
    syncSiteLayerStateFromMap()
  }

  function handleToggleSiteStations() {
    demandMapRef.value?.toggleStationsVisibility?.()
    syncSiteLayerStateFromMap()
  }

  function handleToggleSitePoiVisible() {
    demandMapRef.value?.togglePoiVisibility?.()
    syncSiteLayerStateFromMap()
  }

  function handleToggleSitePoiCategory(categoryId) {
    demandMapRef.value?.togglePoiCategory?.(categoryId)
    syncSiteLayerStateFromMap()
  }

  function resetSiteSuggestionSelection() {
    selectedSiteSuggestionId.value = null
    siteSuggestionSaveError.value = ''
  }

  function cancelSuggestionRequests() {
    siteSuggestionsController?.abort()
    siteSuggestionsController = null
    siteSuggestionSaveController?.abort()
    siteSuggestionSaveController = null
    siteSuggestionsLoading.value = false
    siteSuggestionSaving.value = false
  }

  // 退出登录或会话失效时清空民意参考层，避免下一位登录者看到上一会话的缓存数据。
  function clearSiteSuggestions() {
    cancelSuggestionRequests()
    siteSuggestionsVisible.value = false
    siteSuggestionsPayload.value = null
    siteSuggestionsError.value = ''
    resetSiteSuggestionSelection()
  }

  watch(authState, (state, _, onCleanup) => {
    if (state === 'unauthenticated') {
      cancelSiteRequests()
      clearSiteSuggestions()
    }
    if (state !== 'authenticated') return
    window.addEventListener('keydown', handleSiteKeydown)
    onCleanup(() => window.removeEventListener('keydown', handleSiteKeydown))
  })

  // 按需拉取 PC 管理员民意快照；每次开启都刷新，便于看到其他管理员刚更新的规划进度。
  async function loadSiteSuggestions() {
    siteSuggestionsController?.abort()
    const controller = new AbortController()
    siteSuggestionsController = controller
    siteSuggestionsLoading.value = true
    siteSuggestionsError.value = ''
    try {
      const data = await fetchCollabSiteSuggestions({ signal: controller.signal })
      if (controller.signal.aborted) return
      siteSuggestionsPayload.value = data
    } catch (error) {
      if (!controller.signal.aborted) {
        siteSuggestionsError.value = error?.message || '加载市民建站建议失败'
      }
    } finally {
      if (siteSuggestionsController === controller) {
        siteSuggestionsLoading.value = false
        siteSuggestionsController = null
      }
    }
  }

  function handleToggleSiteSuggestions() {
    if (siteSuggestionsVisible.value) {
      siteSuggestionsVisible.value = false
      resetSiteSuggestionSelection()
      return
    }
    siteSuggestionsVisible.value = true
    void loadSiteSuggestions()
  }

  function handleSelectSiteSuggestion(item) {
    if (!item || item.id == null) return
    selectedSiteSuggestionId.value = item.id
    siteSuggestionSaveError.value = ''
  }

  function handleCloseSiteSuggestionDetail() {
    resetSiteSuggestionSelection()
  }

  // 保存规划阶段与公开回复，并用后端返回记录就地更新快照与详情卡状态。
  async function handleSaveSiteSuggestionProgress(payload) {
    if (!payload || payload.id == null || siteSuggestionSaving.value) return
    siteSuggestionSaveController?.abort()
    const controller = new AbortController()
    siteSuggestionSaveController = controller
    siteSuggestionSaving.value = true
    siteSuggestionSaveError.value = ''
    try {
      const updated = await updateSiteSuggestionProgress(payload.id, {
        progress_stage: payload.progress_stage,
        public_reply: payload.public_reply,
      }, { signal: controller.signal })
      if (controller.signal.aborted) return
      const current = siteSuggestionsPayload.value
      if (current && Array.isArray(current.items)) {
        const items = current.items.map(item => (
          String(item?.id) === String(payload.id)
            ? {
                ...item,
                ...updated,
                wgs84_lng: updated.wgs84_lng ?? item.wgs84_lng,
                wgs84_lat: updated.wgs84_lat ?? item.wgs84_lat,
              }
            : item
        ))
        siteSuggestionsPayload.value = { ...current, items }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        siteSuggestionSaveError.value = error?.message || '保存规划进度失败'
      }
    } finally {
      if (siteSuggestionSaveController === controller) {
        siteSuggestionSaving.value = false
        siteSuggestionSaveController = null
      }
    }
  }

  // 三处界面共用当前方案标识。圈选和落点评估期间保留底层对比选项，暂时收起结果和待保存草稿。
  const sitePlanStatus = computed(() => {
    if (sitePickOperation.value === 'scan') {
      return { label: '正在圈选', message: '正在筛查圈内可选空地。', hasResult: false }
    }
    if (sitePickOperation.value === 'place') {
      return { label: '正在评估自选 P1', message: '正在计算该落点的选址结果。', hasResult: false }
    }
    if (siteBufferZone.value && siteCustomCandidates.value.length === 0) {
      if (siteBufferZone.value.feasible === false) {
        return { label: '圈选 · 暂无可选落点', message: '可调整参数或重新圈选。', hasResult: false }
      }
      return { label: '圈选 · 等待落点', message: '请在地图蓝色区域内选择新站位置。', hasResult: false }
    }
    if (siteLoading.value) {
      return { label: '正在加载选址情景', hasResult: false }
    }
    if (siteError.value || !siteActivePlan.value) {
      return { label: '暂无选址结果', message: siteError.value, hasResult: false }
    }

    const placed = siteCustomCandidates.value[0]
    if (siteBufferZone.value && placed?.feasible === false) {
      return { label: '自选 P1 · 待调整', message: '可查看右侧详情，或在蓝色区域内重新选点。', hasResult: false }
    }

    const candidates = sitePlanCandidates.value
    let label = '现状基线'
    if (siteActivePlan.value?.isStagedCustom && candidates.length > 0) {
      const codes = candidates.map(c => c.code || c.id).join(' + ')
      label = `当前方案（已选 ${candidates.length} 站：${codes}）`
    } else if (candidates.length === 1) {
      const [candidate] = candidates
      const source = candidate.sourceType === 'custom_map_pick' ? '自选' : '预设'
      label = `${source} ${candidate.code}`
      if (candidate.gridId) label += ` · ${candidate.gridId}`
    } else if (candidates.length > 1) {
      label = `组合方案 ${siteActivePlan.value.label}`
    }
    return { label, hasResult: true }
  })

  const siteSelectedCandidate = computed(() => {
    const list = siteZoneCandidates.value
    if (list.length === 0) return null
    const exact = list.find(c => c.id === siteSelectedCandidateId.value)
    if (exact) return exact
    const preferredId = siteDefaultPriorityFocus.value.candidateId
    if (preferredId) {
      const preferred = list.find(c => c.id === preferredId)
      if (preferred) return preferred
    }
    return list[0]
  })

  // N6：当前选中候选点匹配的 candidate_plot 踏勘记录（无匹配返回 null，抽屉整栏不渲染）
  const siteSelectedPlotSurvey = computed(() => (
    matchCandidatePlotSurvey(siteSelectedCandidate.value, siteCollabSurveys.value)
  ))

  // N7：待审 EPC 速勘列表（剔除已本地转候选的速勘点）
  const sitePendingEpcSurveys = computed(() => extractPendingEpcSurveys(siteCollabSurveys.value).filter(
    survey => !sitePromotedEpcSurveyIds.value.includes(String(survey?.survey_id || survey?.id || '')),
  ))

  const siteSelectedCandidateImpact = computed(() => {
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    const cand = siteSelectedCandidate.value
    if (!data || !zone || !cand) return null
    const verification = evaluateCandidateVerification(cand, siteChecklistByCandidateId.value[cand.id])
    return buildCandidateImpactSummary({
      candidate: cand,
      verification,
      zoneGridIds: zone.gridIds,
      gridBaselines: data.gridBaselines,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      demandByGridId: siteDemandByGridId.value,
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
      sitingMode: siteSitingMode.value,
      twoStepAccess: siteTwoStepAccess.value,
      resourceByCandidateId: siteCandidateResources.value,
    })
  })

  // 单站详情和单站方案共用同一套测算，分别传入正在查看的候选点、方案选中的候选点。
  function buildCandidatePostImpact(candidate) {
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    if (!data || !zone || !candidate || candidate.feasible === false) return null
    return buildSitePostConstructionImpact({
      candidate,
      stationConfig: siteStationConfig.value,
      zoneGridIds: zone.gridIds,
      gridBaselines: data.gridBaselines,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      demandByGridId: siteDemandByGridId.value,
      demandSnapshot: siteAnalysis.value?.demandSnapshot || null,
      stations: serviceMapContext.value?.stations || [],
      roadSpeedsGeojson: serviceMapContext.value?.rawRoadSpeeds || null,
      dayType: dayType.value,
      timePeriod: timePeriod.value,
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
      stationMinutesByGrid: siteStationTravel.value,
      trafficFactor: liveTrafficFactor.value,
      longReliabilityById: longReliabilityById.value,
    })
  }

  const sitePostImpact = computed(() => buildCandidatePostImpact(siteSelectedCandidate.value))

  const sitePlanSingleImpact = computed(() => {
    if (!sitePlanStatus.value.hasResult || sitePlanCandidates.value.length !== 1) return null
    const [candidate] = sitePlanCandidates.value
    if (candidate.id === siteSelectedCandidate.value?.id) return sitePostImpact.value
    return buildCandidatePostImpact(candidate)
  })

  const sitePlanStationRelief = computed(() => {
    if (!sitePlanStatus.value.hasResult) return null
    const candidates = sitePlanCandidates.value
    if (candidates.length === 0) return { status: 'baseline' }
    if (siteActivePlan.value.hasExcluded) return { status: 'unavailable' }

    const stationContext = serviceMapContext.value
    const demandSnapshot = siteAnalysis.value?.demandSnapshot
    if (stationContext.error || gridPanelContext.value?.poiError) return { status: 'unavailable' }
    if (!stationContext.stationsLoaded || !demandSnapshot?.poisLoaded) return { status: 'loading' }
    if (candidates.length === 1) return sitePlanSingleImpact.value?.relief || { status: 'unavailable' }

    return computePlanStationRelief({
      candidates,
      stationConfig: siteStationConfig.value,
      zoneGridIds: siteActiveZone.value?.gridIds,
      gridBaselines: siteScenarioData.value?.gridBaselines,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      demandSnapshot,
      stations: stationContext.stations,
      dayType: dayType.value,
      timePeriod: timePeriod.value,
      stationMinutesByGrid: siteStationTravel.value,
      trafficFactor: liveTrafficFactor.value,
      longReliabilityById: longReliabilityById.value,
    })
  })

  const planFinanceCandidateKey = computed(() => {
    const candidates = sitePlanCandidates.value
    if (candidates.length < 2 || siteActivePlan.value?.hasExcluded) return ''
    return JSON.stringify(candidates.map(candidate => candidate.id))
  })

  watch(
    [activeTab, authState, planFinanceCandidateKey, planFinanceRetry, activeRegionId, regionRevision],
    async ([tab, auth, candidateKey], _previous, onCleanup) => {
      if (tab !== 'sites' || auth !== 'authenticated' || !candidateKey) {
        planFinanceRoutes.value = null
        return
      }

      const controller = new AbortController()
      const { signal } = controller
      onCleanup(() => controller.abort())
      planFinanceRoutes.value = { candidateKey, status: 'loading' }
      const candidates = sitePlanCandidates.value

      const regionId = activeRegionId.value
      try {
        const results = await Promise.all(PLAN_FINANCE_SCENARIOS.map(async ({ key }) => {
          const cacheKey = `${regionId}::${key}`
          let data = siteScenarioCache.get(cacheKey)
          if (!data) {
            data = await fetchSiteSelectionScenario(key, { region: regionId, signal })
            if (!signal.aborted && regionId === activeRegionId.value) {
              siteScenarioCache.set(cacheKey, data)
            }
          }
          const travelMinutes = { ...data.candidateTravelMinutes }
          for (const candidate of candidates) {
            if (candidate.sourceType !== 'custom_map_pick') continue
            const cached = siteCustomTravelById.value[candidate.id]
            if (cached?.scenarioKey === key) {
              travelMinutes[candidate.id] = cached.minutes
              continue
            }
            const result = await evaluateSiteSelectionPoint({
              lng: candidate.coordinates[0],
              lat: candidate.coordinates[1],
              radiusM: candidate.searchRadiusM || siteSearchRadiusM.value,
              stationClearanceM: candidate.stationClearanceM ?? siteStationClearanceM.value,
              maxLandPricePerM2: siteMaxLandPricePerM2.value,
              stationConfig: candidate.stationConfig || siteStationConfig.value,
              pinExact: true,
              scenarioKey: key,
              region: regionId,
              signal,
            })
            if (result.feasible === false) throw new Error('自选站未通过全天车程核验')
            travelMinutes[candidate.id] = result.travelMinutes || {}
          }
          return [key, { gridBaselines: data.gridBaselines, candidateTravelMinutes: travelMinutes }]
        }))
        if (!signal.aborted) {
          planFinanceRoutes.value = { candidateKey, status: 'ready', scenarios: Object.fromEntries(results) }
        }
      } catch {
        if (signal.aborted) return
        planFinanceRoutes.value = { candidateKey, status: 'failed' }
        controller.abort()
      }
    },
  )

  const sitePlanInvestment = computed(() => {
    if (!sitePlanStatus.value.hasResult || siteActivePlan.value.hasExcluded) return null
    const candidates = sitePlanCandidates.value
    if (candidates.length === 1) return sitePlanSingleImpact.value?.loadEcon || null
    const demandSnapshot = siteAnalysis.value?.demandSnapshot || null
    const routes = planFinanceRoutes.value
    let financeStatus = 'loading'
    let financeScenarios = null
    if (gridPanelContext.value?.poiError) {
      financeStatus = 'unavailable'
    } else if (routes?.candidateKey === planFinanceCandidateKey.value) {
      if (routes.status === 'failed') financeStatus = 'failed'
      if (routes.status === 'ready' && demandSnapshot?.poisLoaded) financeScenarios = routes.scenarios
    }
    return computePlanInvestment({
      candidates,
      stationConfig: siteStationConfig.value,
      demandSnapshot,
      dayType: dayType.value,
      zoneGridIds: siteActiveZone.value?.gridIds,
      financeScenarios,
      financeStatus,
    })
  })

  // 底部看板专用：按当前激活建设方案（现状 / 仅建 P1 / 仅建 A / 组合）实时计算空间覆盖与公平性对比
  const siteActivePlanSpatialImpact = computed(() => {
    if (!sitePlanStatus.value.hasResult) return null
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    const plan = siteActivePlan.value
    if (!data || !zone) return null
    return computeSpatialCoverageAndEquity({
      zoneGridIds: zone.gridIds,
      gridBaselines: data.gridBaselines,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      demandByGridId: siteDemandByGridId.value,
      demandSnapshot: siteAnalysis.value?.demandSnapshot || null,
      selectedCandidateIds: plan?.selectedIds || [],
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
    })
  })

  // 个人选址工作台大面板（Carrow）实时数据聚合：
  // 直接复用主工作区真实情景、六边形需求快照、既有站点与当前激活新增方案，绝不独立造假数据；
  // 当尚未新增站点时，仅输出真实现状基线指标与既有站点，不虚构任何新增点或增量收益。
  const siteBaselineSpatialImpact = computed(() => {
    const data = siteScenarioData.value
    const zone = siteActiveZone.value
    if (!data || !zone) return null
    return computeSpatialCoverageAndEquity({
      zoneGridIds: zone.gridIds,
      gridBaselines: data.gridBaselines,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      demandByGridId: siteDemandByGridId.value,
      demandSnapshot: siteAnalysis.value?.demandSnapshot || null,
      selectedCandidateIds: [],
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
    })
  })

  const profileWorkspaceSummary = computed(() => {
    const selectedIds = sitePlanStatus.value.hasResult
      ? (siteActivePlan.value?.selectedIds || [])
      : []
    const hasAddedStations = selectedIds.length > 0
    const addedStations = hasAddedStations ? (sitePlanCandidates.value || []) : []
    const relievedStations = hasAddedStations
      ? (sitePlanStationRelief.value?.relievedStations || [])
      : []

    return {
      regionName: activeRegionMeta.value?.name || activeRegionId.value,
      scenarioLabel: siteScenarioTag.value || '工作日 · 上午',
      planTitle: hasAddedStations
        ? (siteActivePlan.value?.label || sitePlanStatus.value.title || '当前新增方案')
        : '现状基线（未新增站点）',
      hasAddedStations,
      thresholdMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
      maxStations: siteMaxStations.value,
      spatialImpact: hasAddedStations
        ? (siteActivePlanSpatialImpact.value || siteBaselineSpatialImpact.value)
        : siteBaselineSpatialImpact.value,
      addedStations,
      relievedStations,
      investment: hasAddedStations ? sitePlanInvestment.value : null,
      solverComparison: hasAddedStations ? siteSolverComparison.value : null,
      currentDraft: hasAddedStations ? siteCurrentPlanDraft.value : null,
      hexGridGeojson: siteAnalysis.value?.hexGrid || null,
      demandDetailsByGridId: siteAnalysis.value?.demandSnapshot?.detailsByGridId || null,
      existingStations: serviceMapContext.value.stations || [],
    }
  })

  // 方案库弹窗草稿：把当前地图情景、预算、已选候选点、覆盖率（0..1）与完整评估快照打包透传给 SitePlansModal 与评估报告
  const siteCurrentPlanDraft = computed(() => {
    if (!sitePlanStatus.value.hasResult) return null
    const spatial = siteActivePlanSpatialImpact.value
    const decision = siteDecisionImpact.value
    const invest = sitePlanInvestment.value
    const rawPct = spatial?.afterCoveragePct
    const coverageRate = Number.isFinite(rawPct)
      ? Math.max(0, Math.min(1, Number((rawPct / 100).toFixed(4))))
      : null
    const selectedIds = siteActivePlan.value.selectedIds
    const substations = serviceMapContext.value?.substationsGeojson || []
    const snapshotCandidates = sitePlanCandidates.value
      .map(cand => {
        const cfg = cand.stationConfig || siteStationConfig.value
        const capexBreakdown = estimateCandidateCapexBreakdown({
          candidate: cand,
          stationConfig: cfg,
          landMode: siteLandMode.value,
          substations,
        })
        const capexTotalWan = Number.isFinite(capexBreakdown?.capexWan)
          ? capexBreakdown.capexWan
          : (cand.estimatedTotalCostWan ?? null)
        return {
          id: cand.id,
          name: cand.name || cand.shortName || cand.id,
          coordinates: Array.isArray(cand.coordinates) ? cand.coordinates : null,
          isCustom: cand.sourceType === 'custom_map_pick' || String(cand.id).startsWith('custom_'),
          searchRadiusM: cand.searchRadiusM || siteSearchRadiusM.value,
          stationConfig: cfg,
          capexTotalWan,
          estimatedTotalCostWan: capexTotalWan,
        }
      })

    const totalTransformerKva = snapshotCandidates.reduce(
      (sum, item) => sum + (Number(item?.stationConfig?.transformerKva) || 0),
      0,
    )
    // 先基于全量受分流老站计算总数与解压站数，再取前 6 项供报告明细展示，避免统计截断
    const allRelievedRows = (decision?.neighbors?.list || sitePlanStationRelief.value?.relievedStations || [])
      .map(st => ({
        id: st.id,
        name: st.name,
        beforeLoadPct: st.beforeLoadPct ?? null,
        afterLoadPct: st.afterLoadPct ?? null,
        loadDropPct: st.loadDropPct ?? null,
        queueDropMin: st.queueDropMin ?? null,
      }))
    const relievedRows = allRelievedRows.slice(0, 6)

    const dailyAddedKwh = invest?.financeStatus === 'ready'
      ? (Number.isFinite(invest.dailyAddedKwh) ? invest.dailyAddedKwh : null)
      : (Number.isFinite(decision?.finance?.dailyAddedKwh) ? decision.finance.dailyAddedKwh : null)
    const annualNetRevenueWan = invest?.financeStatus === 'ready'
      ? (Number.isFinite(invest.annualNetRevenueWan) ? invest.annualNetRevenueWan : null)
      : (Number.isFinite(decision?.finance?.annualNetRevenueWan) ? decision.finance.annualNetRevenueWan : null)
    const hasStaticPayback = invest?.financeStatus === 'ready' && Number.isFinite(invest.paybackYears)
    const paybackMode = hasStaticPayback ? 'static' : (Number.isFinite(decision?.finance?.dynamicPaybackYears) ? 'dynamic' : 'static')
    const paybackYears = hasStaticPayback
      ? invest.paybackYears
      : (Number.isFinite(decision?.finance?.dynamicPaybackYears) ? decision.finance.dynamicPaybackYears : null)

    const totalCapexWanVal = Number.isFinite(invest?.totalCapexWan)
      ? invest.totalCapexWan
      : (Number.isFinite(decision?.finance?.totalCapexWan) ? decision.finance.totalCapexWan : null)
    const gainedDemandVal = Number.isFinite(siteActivePlan.value.evaluation.gainedDemand)
      ? siteActivePlan.value.evaluation.gainedDemand
      : null
    const gapPer10kWanVal = computeGapReductionPer10kWan(gainedDemandVal, totalCapexWanVal)

    return {
      regionId: activeRegionId.value,
      scenario: `${dayType.value}_${timePeriod.value}`,
      scenarioLabel: siteScenarioTag.value,
      thresholdMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
      maxStations: Math.max(1, Math.min(20, Math.max(siteMaxStations.value, selectedIds.length))),
      selectedCandidateIds: selectedIds,
      coverageRate,
      snapshot: {
        regionName: activeRegionMeta.value?.name || activeRegionId.value,
        coverage: {
          ...siteActivePlan.value.evaluation.coverage,
          mode: siteActivePlan.value.evaluation.sitingMode || siteSitingMode.value,
          boundedCapacity: Boolean(siteActivePlan.value.evaluation.boundedCapacity),
          channel: siteAccessChannel.value,
          channelMatched: Boolean(siteActivePlan.value.evaluation.channelMatched),
          modelVersion: 'cl-rfc-27-v1',
          highDemandPercentile: siteHighDemandPercentile.value,
          gClassCounts: siteTwoStepAccess.value?.gClassCounts ? { ...siteTwoStepAccess.value.gClassCounts } : null,
          reliabilityPending: Boolean(siteReliabilityNotice.value),
          basis: siteActivePlan.value.evaluation.demandBasis,
          region: activeRegionId.value,
          scenario: siteScenarioKey.value,
          thresholdMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
          assetVersion: activeRegionMeta.value?.asset_version ?? 'baseline',
          trafficSource: liveTrafficFactorInfo.value.basis,
          trafficFactor: liveTrafficFactor.value,
        },
        substationRecommendations: sitePlanCandidates.value
          .filter(cand => cand?.substationAction)
          .map(cand => ({
            candidateId: cand.id,
            candidateName: cand.name || cand.shortName || cand.id,
            gClass: cand.gClass || null,
            action: cand.substationAction.action,
            label: cand.substationAction.label,
            detail: cand.substationAction.detail,
          })),
        stationConfig: siteStationConfig.value,
        candidates: snapshotCandidates,
        constraints: {
          maxBudgetWan: siteMaxBudgetWan.value,
          maxTotalTransformerKva: siteMaxTransformerKva.value,
          maxQueueMinutes: siteMaxQueueMinutes.value,
          landModeLabel: decision?.landModeLabel || siteLandMode.value,
          landMode: siteLandMode.value,
          maxLandPricePerM2: siteMaxLandPricePerM2.value,
          stationClearanceM: siteStationClearanceM.value,
        },
        constraintComparison: siteConstraintComparison.value,
        annualizedSocialCostCurve: siteAnnualizedSocialCostCurve.value,
        metrics: {
          baselineCoveragePct: Number.isFinite(spatial?.beforeCoveragePct) ? spatial.beforeCoveragePct : null,
          afterCoveragePct: Number.isFinite(rawPct) ? rawPct : null,
          addedCoveragePct: Number.isFinite(spatial?.gainPctPoints) ? spatial.gainPctPoints : null,
          blindClearedCount: Number.isFinite(spatial?.newlyCoveredGridCount) ? spatial.newlyCoveredGridCount : null,
          remainingBlindCount: Number.isFinite(spatial?.afterBlindCount) ? spatial.afterBlindCount : null,
          beforeGini: Number.isFinite(spatial?.beforeGini) ? spatial.beforeGini : null,
          afterGini: Number.isFinite(spatial?.afterGini) ? spatial.afterGini : null,
          giniDelta: Number.isFinite(spatial?.giniDelta) ? spatial.giniDelta : null,
          savedJourneyMin: Number.isFinite(decision?.journey?.savedTotalMin) ? decision.journey.savedTotalMin : null,
          totalCapexWan: totalCapexWanVal,
          gainedDemand: gainedDemandVal,
          gapPer10kWan: gapPer10kWanVal,
          totalTransformerKva: totalTransformerKva > 0 ? totalTransformerKva : null,
          dailyAddedKwh,
          annualNetRevenueWan,
          paybackYears,
          paybackMode,
          irrPct: Number.isFinite(decision?.finance?.irrPct) ? decision.finance.irrPct : null,
          breakEvenDailyKwhPerGun: Number.isFinite(decision?.finance?.breakEvenDailyKwhPerGun)
            ? decision.finance.breakEvenDailyKwhPerGun
            : null,
          npv10Wan: Number.isFinite(decision?.finance?.npv10Wan) ? decision.finance.npv10Wan : null,
          paybackRangeYears: decision?.finance?.paybackRangeYears
            ? { ...decision.finance.paybackRangeYears }
            : null,
          financeAssumptions: decision?.finance?.assumptions
            ? { ...decision.finance.assumptions }
            : null,
          relievedStationCount: allRelievedRows.length,
          overloadRelievedCount: allRelievedRows.filter(st => st.beforeLoadPct >= 80 && st.afterLoadPct < 80).length,
          relievedStations: relievedRows,
          isGreedyOptimal: siteSolverComparison.value?.isGreedyOptimal ?? null,
          optimalityGapRatePct: siteSolverComparison.value?.optimalityGapRatePct ?? null,
          rejectedCount: siteRejectedCandidates.value?.length ?? 0,
        },
      },
    }
  })

  // 底部看板专用：聚焦「建设所在六边形及周边可影响局域」（不按全区稀释），量化真实局部减压幅度与 8 方位主减压方向
  const siteLocalHexImpact = computed(() => {
    if (!sitePlanStatus.value.hasResult) return null
    const spatial = siteActivePlanSpatialImpact.value
    const planCandidates = sitePlanCandidates.value
    const currentCand = siteSelectedCandidate.value
    const anchorCandidate = planCandidates.find(c => c.id === currentCand?.id)
      || planCandidates[0]
      || currentCand
      || null
    if (!anchorCandidate) return null

    return computeLocalHexImpact({
      anchorCandidate,
      planCandidates,
      hexGridGeojson: siteAnalysis.value?.hexGrid || null,
      spatialImpact: spatial,
      stations: serviceMapContext.value?.stations || [],
      stationConfig: siteStationConfig.value,
    })
  })

  const siteCurtainEnabled = computed(() => Boolean(
    sitePlanStatus.value.hasResult
    && sitePlanCandidates.value.length > 0
    && siteLocalHexImpact.value,
  ))

  // 建后五维综合决策指标（旅程耗时、老站复活/蚕食、因果流构成、21座变电站外线与三模式10年折现NPV）
  const siteDecisionImpact = computed(() => {
    if (!sitePlanStatus.value.hasResult || sitePlanCandidates.value.length === 0) return null
    return buildSiteDecisionImpact({
      candidates: sitePlanCandidates.value,
      stationConfig: siteStationConfig.value,
      landMode: siteLandMode.value,
      spatialImpact: siteActivePlanSpatialImpact.value,
      localImpact: siteLocalHexImpact.value,
      stationRelief: sitePlanStationRelief.value,
      investment: sitePlanInvestment.value,
      substations: serviceMapContext.value?.substationsGeojson || [],
      financeAssumptions: siteFinanceAssumptions.value,
    })
  })

  function handleToggleSiteCurtain(forceNext = null) {
    if (!siteCurtainEnabled.value) {
      siteCurtainOpen.value = false
      return
    }
    const next = typeof forceNext === 'boolean' ? forceNext : !siteCurtainOpen.value
    if (next === siteCurtainOpen.value) return
    if (next) {
      sitePanelsBeforeCurtain = {
        left: siteLeftIslandOpen.value,
        right: siteDrawerOpen.value,
      }
      siteLeftIslandOpen.value = false
      siteDrawerOpen.value = false
      siteCurtainOpen.value = true
    } else {
      siteCurtainOpen.value = false
      siteLeftIslandOpen.value = sitePanelsBeforeCurtain.left
      siteDrawerOpen.value = sitePanelsBeforeCurtain.right
    }
  }

  watch(
    () => [activeTab.value, siteCurtainEnabled.value, Boolean(serviceMapContext.value?.is3DMode)],
    ([tab, enabled, in3D]) => {
      if (siteCurtainOpen.value && (tab !== 'sites' || !enabled || in3D)) {
        siteCurtainOpen.value = false
        siteLeftIslandOpen.value = sitePanelsBeforeCurtain.left
        siteDrawerOpen.value = sitePanelsBeforeCurtain.right
      }
    },
  )

  const siteShowRightDrawer = computed(() => (
    Boolean(siteInspectedImpact.value || (siteDrawerOpen.value && (siteSelectedCandidateImpact.value || siteSelectedContourRegion.value)))
  ))

  // 选点后查看周边可用停车载体（地上公共停车场 + 地下车库/地下室，不作前置过滤约束）
  const siteSelectedNearbyCarriers = computed(() => {
    const cand = siteSelectedCandidate.value
    if (!cand) return null
    if (cand.nearbyCarriers) return cand.nearbyCarriers
    return findNearbyParkingCarriers(cand.coordinates, gridPanelContext.value?.rawPoisWgs84, 450)
  })

  const siteMapPayload = computed(() => ({
    loading: siteLoading.value,
    error: siteError.value,
    scenarioTag: siteScenarioTag.value,
    scenarioSummary: siteScenarioSummary.value,
    sitingMode: siteSitingMode.value,
    highDemandPercentile: siteHighDemandPercentile.value,
    accessChannel: siteAccessChannel.value,
    twoStepAccess: siteTwoStepAccess.value,
    candidateTravelMinutes: siteMergedTravelMinutes.value,
    zone: siteActiveZone.value,
    gapAnalysis: siteGapAnalysis.value,
    activeGapTierFilter: siteActiveGapTierFilter.value,
    activeBlankSpotGridId: siteActiveBlankSpotGridId.value || siteDefaultPriorityFocus.value.gridId || '',
    bufferFitKey: siteBufferFitKey.value,
    bufferZone: siteBufferZone.value,
    stationConfig: siteStationConfig.value,
    candidates: siteZoneCandidates.value,
    bestCandidateId: siteOptimalRanking.value.bestCandidateId || '',
    checklistByCandidateId: siteChecklistByCandidateId.value,
    activePlan: sitePlanStatus.value.hasResult ? siteActivePlan.value : null,
    stagedCandidateIds: siteStagedCandidateIds.value,
    selectedCandidateId: siteSelectedCandidate.value?.id || '',
    selectedContourRegion: siteSelectedContourRegion.value,
    relievedStations: selectVisibleReliefStations(sitePlanStationRelief.value?.relievedStations),
    pickMode: sitePickMode.value,
    hasSavedRange: siteHasSavedRange.value,
    contourViewMode: siteContourViewMode.value,
    searchRadiusM: siteSearchRadiusM.value,
    pickingLoading: sitePickingLoading.value,
    pickError: sitePickError.value,
    districtBuildable: siteDistrictBuildable.value,
    districtBuildableLoading: siteDistrictBuildableLoading.value,
    districtBuildableError: siteDistrictBuildableError.value,
    mapMode: siteMapMode.value,
    showDistrictBuildable: siteMapMode.value === 'blank_spots',
    curtainOpen: siteCurtainOpen.value && siteCurtainEnabled.value,
    localImpact: siteLocalHexImpact.value,
    decisionImpact: siteDecisionImpact.value,
    spatialImpact: siteActivePlanSpatialImpact.value,
    curtainLeftOffsetPx: siteLeftIslandOpen.value ? 404 : 66,
    curtainRightOffsetPx: siteShowRightDrawer.value ? 364 : 18,
  }))

  async function loadDistrictBuildableOverview() {
    if (activeTab.value !== 'sites' || siteMapMode.value !== 'blank_spots') return
    siteDistrictBuildableController?.abort()
    const controller = new AbortController()
    siteDistrictBuildableController = controller
    siteDistrictBuildableLoading.value = true
    siteDistrictBuildableError.value = ''

    try {
      const regionId = activeRegionId.value
      const data = await fetchDistrictBuildableOverview({
        scenarioKey: `${dayType.value}_${timePeriod.value}`,
        stationClearanceM: siteStationClearanceM.value,
        stationTier: siteStationConfig.value?.tier || 'standard',
        excludeBuildings: true,
        avoidCongestedRoads: false,
        region: regionId,
        signal: controller.signal,
      })
      if (controller.signal.aborted || regionId !== activeRegionId.value) return
      siteDistrictBuildable.value = data
    } catch (error) {
      if (controller.signal.aborted) return
      siteDistrictBuildableError.value = error?.message || '全区可建空间加载失败'
    } finally {
      if (!controller.signal.aborted) {
        siteDistrictBuildableLoading.value = false
      }
    }
  }

  watch(
    [
      activeTab,
      siteMapMode,
      authState,
      dayType,
      timePeriod,
      () => siteStationConfig.value?.tier || 'standard',
      siteStationClearanceM,
      activeRegionId,
      regionRevision,
    ],
    ([tab, mode, state]) => {
      if (state === 'authenticated' && tab === 'sites' && mode === 'blank_spots') {
        void loadDistrictBuildableOverview()
      }
    },
    { immediate: true },
  )

  async function refreshCustomCandidateForScenario(scenarioKey, signal) {
    const candidates = siteCustomCandidates.value
    if (!candidates.length) return
    const pending = candidates.filter(
      cand => Array.isArray(cand?.coordinates)
        && cand.coordinates.length >= 2
        && siteCustomTravelById.value[cand.id]?.scenarioKey !== scenarioKey,
    )
    if (!pending.length) return
    const regionId = activeRegionId.value
    const settled = await Promise.allSettled(
      pending.map(async candidate => {
        const result = await evaluateSiteSelectionPoint({
          lng: candidate.coordinates[0],
          lat: candidate.coordinates[1],
          radiusM: candidate.searchRadiusM || siteSearchRadiusM.value,
          stationClearanceM: siteStationClearanceM.value,
          maxLandPricePerM2: siteMaxLandPricePerM2.value,
          pinExact: true,
          stationConfig: candidate.stationConfig || siteStationConfig.value,
          scenarioKey,
          region: regionId,
          signal,
        })
        return { id: candidate.id, minutes: result.travelMinutes || {} }
      }),
    )
    if (signal.aborted || regionId !== activeRegionId.value || scenarioKey !== siteScenarioKey.value) return
    const currentIds = new Set(siteCustomCandidates.value.map(c => c.id))
    const nextTravel = {}
    for (const [id, entry] of Object.entries(siteCustomTravelById.value)) {
      if (currentIds.has(id) && entry?.scenarioKey === scenarioKey) {
        nextTravel[id] = entry
      }
    }
    for (const item of settled) {
      if (item.status === 'fulfilled' && currentIds.has(item.value.id)) {
        nextTravel[item.value.id] = { scenarioKey, minutes: item.value.minutes }
      }
    }
    siteCustomTravelById.value = nextTravel
  }

  async function loadSiteSelectionData() {
    siteFetchController?.abort()
    const controller = new AbortController()
    siteFetchController = controller
    const requestId = ++siteFetchSeq
    const scenarioKey = siteScenarioKey.value

    const regionId = activeRegionId.value
    const cacheKey = `${regionId}::${scenarioKey}`

    siteLoading.value = true
    siteError.value = ''

    try {
      const data = await fetchSiteSelectionScenario(scenarioKey, { region: regionId, signal: controller.signal })
      if (requestId !== siteFetchSeq || regionId !== activeRegionId.value) return
      siteScenarioCache.set(cacheKey, data)
      rawSiteScenarioData.value = data

      const zones = [...(data.zones || []), buildDistrictAllZone(data)].filter(Boolean)
      if (!zones.some(z => z.id === siteActiveZoneId.value)) {
        siteActiveZoneId.value = zones[0]?.id || 'zone_north'
      }
      const zone = zones.find(z => z.id === siteActiveZoneId.value) || zones[0]
      const validIds = new Set([
        ...(zone?.candidateIds || []),
        ...siteCustomCandidates.value.map(c => c.id),
      ])
      if (zone && !validIds.has(siteSelectedCandidateId.value)) {
        siteSelectedCandidateId.value = zone.candidateIds[0] || ''
      }
      await refreshCustomCandidateForScenario(scenarioKey, controller.signal)
    } catch (error) {
      if (error?.name === 'AbortError' || requestId !== siteFetchSeq) return
      siteError.value = error?.message || '加载新增选址情景数据失败'
    } finally {
      if (requestId === siteFetchSeq) {
        siteLoading.value = false
      }
    }
  }

  function handleSelectSiteZone(zoneId) {
    if (!zoneId || zoneId === siteActiveZoneId.value) return
    siteActiveZoneId.value = zoneId
    const nextZone = siteZonesList.value.find(z => z.id === zoneId)
    if (nextZone) {
      siteMaxStations.value = nextZone.defaultBudget || 2
      const nextCustom = siteCustomCandidates.value.find(c => nextZone.isDistrictAll || c.zoneId === zoneId)
      siteSelectedCandidateId.value = nextCustom?.id || nextZone.candidateIds?.[0] || ''
      siteSelectedContourRegion.value = null
      siteActivePlanKey.value = ''
    }
  }

  function handleToggleSiteIndex() {
    handleResetSitePlan()
    demandMapRef.value?.resetDistrictView?.()
  }

  function handleChangeSiteMaxStations(nextCount) {
    const upper = siteActiveZone.value?.maxRecommendedBudget || 5
    siteMaxStations.value = Math.max(1, Math.min(upper, Number(nextCount) || 1))
  }

  function handleGenerateSitePlan() {
    const greedy = siteGreedyResult.value
    const bestId = siteOptimalRanking.value.bestCandidateId

    let plan
    if (greedy?.selectedIds.length > 0) {
      plan = siteComparisonPlans.value.find(p => (
        p.selectedIds.length === greedy.selectedIds.length
        && p.selectedIds.every((id, idx) => id === greedy.selectedIds[idx])
      ))
    }
    handleSelectSitePlan(plan?.key || (bestId ? `only_${bestId}` : 'baseline'), { showCandidate: true })
  }

  function handleSelectSitePlan(key, { showCandidate = false } = {}) {
    const plan = siteComparisonPlans.value.find(item => item.key === key)
    if (!plan) return

    siteActivePlanKey.value = key
    siteSelectedContourRegion.value = null
    const candidate = sitePlanCandidates.value[0]
    if (!candidate) {
      siteDrawerOpen.value = false
      return
    }
    siteSelectedCandidateId.value = candidate.id
    if (showCandidate || siteDrawerOpen.value) {
      siteDrawerOpen.value = true
      demandMapRef.value?.focusSiteCandidate?.(candidate)
    }
  }

  function handleResetSitePlan() {
    pendingSitingJump.value = null
    savedPresetConfigs.value = new Map()
    siteStagedCandidateIds.value = []
    handleClearSiteBuffer()
    siteChecklistByCandidateId.value = {}
    sitePickMode.value = false
    siteActiveGapTierFilter.value = 'all'
    siteActiveBlankSpotGridId.value = ''
    siteSearchRadiusM.value = 1000
    siteStationClearanceM.value = DEFAULT_SITE_STATION_CLEARANCE_M
    siteMaxLandPricePerM2.value = null
    siteStationConfig.value = computeStationConfigMetrics({ tier: 'standard', gunCount: 10, gunPowerKw: 120 })
    siteMaxBudgetWan.value = null
    siteMaxTransformerKva.value = null
    siteMaxQueueMinutes.value = null
    siteMaxStations.value = 2
    siteSelectedCandidateId.value = siteActiveZone.value?.candidateIds?.[0] || ''
    siteActivePlanKey.value = ''
  }

  const restoreMessage = ref('')
  const restoreController = shallowRef(null)
  function cancelPlanRestore() {
    restoreController.value?.abort()
    restoreController.value = null
    restoreMessage.value = ''
  }

  watch([sitePlansModalOpen, activeRegionId, regionRevision, activeTab, authState], cancelPlanRestore, { flush: 'sync' })

  async function handleApplySavedPlan(plan) {
    cancelPlanRestore()
    const controller = new AbortController()
    restoreController.value = controller
    restoreMessage.value = '正在核对站点和约束…'
    try {
      const next = await prepareSavedPlan(plan, availableRegions.value, controller.signal)
      if (controller.signal.aborted || restoreController.value !== controller) return
      restoreController.value = null
      siteFetchController?.abort()
      siteFetchSeq += 1
      siteLoading.value = false
      if (siteCurtainOpen.value) handleToggleSiteCurtain(false)
      if (activeTab.value !== 'sites') selectTab('sites')
      if (plan.region !== activeRegionId.value) handleSelectRegion(plan.region)
      else handleResetSitePlan()
      const [day, ...period] = plan.scenario.split('_')
      dayType.value = day
      changeTimePeriod(period.join('_'))
      restoredScenario = next.data
      rawSiteScenarioData.value = next.data
      // 情景切换的 watch 不应再请求一次并覆盖刚核验过的站点。
      nextTick(() => { restoredScenario = null })
      siteScenarioCache.set(`${plan.region}::${plan.scenario}`, next.data)
      siteError.value = ''
      siteMaxBudgetWan.value = next.constraints.budget
      siteMaxTransformerKva.value = next.constraints.transformer
      siteMaxQueueMinutes.value = next.constraints.queue
      siteStationClearanceM.value = next.constraints.clearance
      siteMaxLandPricePerM2.value = next.constraints.landPrice
      siteLandMode.value = next.constraints.landMode
      savedPresetConfigs.value = next.configs
      siteStationConfig.value = next.config
      siteMaxStations.value = next.maxStations
      siteCustomCandidates.value = next.custom
      siteCustomTravelById.value = next.travel
      siteStagedCandidateIds.value = next.ids
      siteActivePlanKey.value = next.ids.length ? 'staged_current' : 'baseline'
      siteSelectedCandidateId.value = next.ids[0] || ''
      siteDrawerOpen.value = next.ids.length > 0
      sitePlansModalOpen.value = false
      sitePickHint.value = plan.threshold_minutes === FIXED_SITE_TRAVEL_LIMIT_MIN
        ? `已加载「${plan.name}」`
        : `已按 10 分钟重算「${plan.name}」副本，另存后入库，原方案未修改`
      if (liveTrafficVisible.value) sitePickHint.value += ' · 当前按实时路况重算'
      const first = siteZoneCandidates.value.find(c => c.id === next.ids[0])
      if (first) demandMapRef.value?.focusSiteCandidate?.(first)
    } catch (error) {
      if (restoreController.value !== controller || controller.signal.aborted) return
      restoreMessage.value = error?.message || '加载失败，原工作台未改变'
      restoreController.value = null
    }
  }

  function handleClearSiteBuffer() {
    sitePickController?.abort()
    sitePickController = null
    sitePickOperation.value = ''
    siteBufferZone.value = null
    // 清除缓冲区时保留用户已加入「当前方案」的自选站点，仅剥离缓冲区轮廓覆盖物
    const stagedSet = new Set(siteStagedCandidateIds.value)
    const keptCustom = siteCustomCandidates.value
      .filter(c => stagedSet.has(c.id))
      .map(c => ({
        ...c,
        clickCoordinates: null,
        contourRegions: [],
        buildableGeometry: null,
      }))
    siteCustomCandidates.value = keptCustom
    const nextTravel = {}
    for (const c of keptCustom) {
      if (siteCustomTravelById.value[c.id]) {
        nextTravel[c.id] = siteCustomTravelById.value[c.id]
      }
    }
    siteCustomTravelById.value = nextTravel
    siteSelectedContourRegion.value = null
    sitePendingPickCoords.value = null
    siteContourViewMode.value = 'vector'
    sitePickError.value = ''
    sitePickHint.value = ''
    siteBufferFitKey.value = ''
    if (siteStagedCandidateIds.value.length > 0) {
      siteActivePlanKey.value = 'staged_current'
    } else if (siteActivePlanKey.value.startsWith('only_custom_') || siteActivePlanKey.value.startsWith('combo_')) {
      siteActivePlanKey.value = ''
    }
    siteInspectedImpact.value = null
    siteDrawerOpen.value = false
  }

  function handleFocusBlankSpot(spot) {
    if (!spot) return
    siteActiveBlankSpotGridId.value = spot.gridId
    if (Array.isArray(spot.centerWgs84) && spot.centerWgs84.length >= 2) {
      demandMapRef.value?.focusSiteCandidate?.({ coordinates: spot.centerWgs84 })
    }
  }

  function handleFocusGapGrid({ gridId, candidate = null, centerWgs84 = null } = {}) {
    if (!gridId) return
    siteActiveBlankSpotGridId.value = String(gridId)
    if (candidate) {
      handleFocusSiteCandidate(candidate)
    } else if (Array.isArray(centerWgs84) && centerWgs84.length >= 2) {
      demandMapRef.value?.focusSiteCandidate?.({ coordinates: centerWgs84 })
    }
  }

  function handleScanBlankSpot(spot) {
    if (!spot || !Array.isArray(spot.centerWgs84) || spot.centerWgs84.length < 2) return
    siteActiveBlankSpotGridId.value = spot.gridId
    void runAtlasBufferScan({
      lng: spot.centerWgs84[0],
      lat: spot.centerWgs84[1],
      refit: true,
    })
  }

  function approxMetricDistM(coordsA, coordsB) {
    if (!Array.isArray(coordsA) || !Array.isArray(coordsB)) return Infinity
    const cosLat = Math.cos((((coordsA[1] + coordsB[1]) * 0.5) * Math.PI) / 180)
    const dx = (coordsA[0] - coordsB[0]) * 111320 * cosLat
    const dy = (coordsA[1] - coordsB[1]) * 111320
    return Math.hypot(dx, dy)
  }

  function isCoordsInsideBufferRegions(coords, bufferZone) {
    if (!Array.isArray(coords) || !bufferZone) return false
    const regions = Array.isArray(bufferZone.contourRegions) ? bufferZone.contourRegions : []
    return regions.some(reg => Array.isArray(reg.ringsWgs84) && pointInPolygonRings(coords, reg.ringsWgs84))
  }

  function rescanActiveBufferIfPresent({ refit = false } = {}) {
    const existing = siteBufferZone.value
    const center = existing?.clickCoordinates
    if (!Array.isArray(center) || center.length < 2) return
    void runAtlasBufferScan({
      lng: center[0],
      lat: center[1],
      refit,
      preservePlacedPin: true,
    })
  }

  function handleChangeSiteSearchRadius(nextRadiusM) {
    siteSearchRadiusM.value = Math.max(250, Math.min(2500, Math.round(Number(nextRadiusM) || 1000)))
    rescanActiveBufferIfPresent({ refit: true })
  }

  function handleChangeSiteStationClearance(nextClearanceM) {
    siteStationClearanceM.value = Math.max(150, Math.min(500, Math.round(Number(nextClearanceM) || DEFAULT_SITE_STATION_CLEARANCE_M)))
    rescanActiveBufferIfPresent({ refit: false })
  }

  function handleChangeSiteMaxLandPrice(nextCap) {
    siteMaxLandPricePerM2.value = nextCap == null ? null : Math.max(1000, Math.min(6000, Math.round(Number(nextCap))))
    rescanActiveBufferIfPresent({ refit: false })
  }

  function syncCustomCandidatesStationConfig(nextConfig) {
    if (siteCustomCandidates.value.length === 0) return
    siteCustomCandidates.value = siteCustomCandidates.value.map(cand => ({
      ...cand,
      stationConfig: nextConfig,
    }))
  }

  function handleSelectStationTier(tierKey) {
    const preset = STATION_TIER_OPTIONS.find(t => t.key === tierKey)
    if (!preset) return
    const nextConfig = computeStationConfigMetrics({
      tier: preset.key,
      gunCount: preset.defaultGunCount,
      gunPowerKw: preset.defaultGunPowerKw,
    })
    siteStationConfig.value = nextConfig
    syncCustomCandidatesStationConfig(nextConfig)
    rescanActiveBufferIfPresent({ refit: false })
  }

  function handleChangeSiteStationConfig(partial) {
    const nextConfig = computeStationConfigMetrics({
      ...siteStationConfig.value,
      ...(partial || {}),
    })
    siteStationConfig.value = nextConfig
    syncCustomCandidatesStationConfig(nextConfig)
    rescanActiveBufferIfPresent({ refit: false })
  }

  // N6 外业踏勘回填：写入财务增容附加，并按实测可建快慢枪数回填站型枪数
  function handleApplyPlotSurvey(payload) {
    const survey = payload?.survey || payload
    const patch = payload?.patch && typeof payload.patch === 'object'
      ? payload.patch
      : buildFinancePatchFromSurvey(survey)
    if (!patch || typeof patch !== 'object') return
    if (Object.hasOwn(patch, 'gridUpgradeExtraWan')) {
      siteFinanceAssumptions.value = {
        ...DEFAULT_FINANCE_ASSUMPTIONS,
        ...siteFinanceAssumptions.value,
        gridUpgradeExtraWan: patch.gridUpgradeExtraWan,
      }
    }
    const hasDc = Object.hasOwn(patch, 'dcGuns')
    const hasAc = Object.hasOwn(patch, 'acGuns')
    if (!hasDc && !hasAc) return
    const totalGuns = (hasDc ? Number(patch.dcGuns) : 0) + (hasAc ? Number(patch.acGuns) : 0)
    if (!Number.isFinite(totalGuns) || totalGuns <= 0) return
    const nextConfig = computeStationConfigMetrics({
      ...siteStationConfig.value,
      gunCount: totalGuns,
    })
    siteStationConfig.value = nextConfig
    syncCustomCandidatesStationConfig(nextConfig)
    rescanActiveBufferIfPresent({ refit: false })
  }

  // N7 EPC 速勘转候选点：按踏勘坐标复用现有自选落点评估逻辑
  function handlePromoteEpcSurvey(survey) {
    if (!survey) return
    const key = String(survey.survey_id || survey.id || '')
    if (key && !sitePromotedEpcSurveyIds.value.includes(key)) {
      sitePromotedEpcSurveyIds.value = [...sitePromotedEpcSurveyIds.value, key]
    }
    const lng = Number(survey.lng)
    const lat = Number(survey.lat)
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
    void handlePlaceSiteInBuffer({ lng, lat, region: null })
  }

  function handleResetSpatialFilters() {
    siteSearchRadiusM.value = 1000
    siteStationClearanceM.value = DEFAULT_SITE_STATION_CLEARANCE_M
    siteMaxLandPricePerM2.value = null
    rescanActiveBufferIfPresent({ refit: false })
  }

  function handleChangeSiteMaxBudgetWan(nextVal) {
    siteMaxBudgetWan.value = nextVal == null ? null : Math.max(10, Math.min(5000, Math.round(Number(nextVal))))
  }

  function handleChangeSiteMaxTransformerKva(nextVal) {
    siteMaxTransformerKva.value = nextVal == null ? null : Math.max(100, Math.min(20000, Math.round(Number(nextVal))))
  }

  function handleChangeSiteMaxQueueMinutes(nextVal) {
    siteMaxQueueMinutes.value = nextVal == null ? null : Math.max(1, Math.min(60, Math.round(Number(nextVal) * 10) / 10))
  }

  function handleResetSolverConstraints() {
    siteMaxBudgetWan.value = null
    siteMaxTransformerKva.value = null
    siteMaxQueueMinutes.value = null
  }

  async function handleOpenSiteParamsTab() {
    if (!siteSelectedCandidateId.value && siteZoneCandidates.value.length > 0) {
      siteSelectedCandidateId.value = siteZoneCandidates.value[0].id
    }
    siteSelectedContourRegion.value = null
    siteDrawerOpen.value = true
    await nextTick()
    siteDrawerRef.value?.openTab?.('params')
  }

  function handlePickSitePoint({ lng, lat }) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
    sitePickError.value = ''
    // 若当前已生成探索缓冲区且点击落在圆内非蓝区（已被建筑/水体/居住区剔除），仅轻提示请在蓝色可建空地内落点
    const buf = siteBufferZone.value
    if (buf && Array.isArray(buf.clickCoordinates)) {
      const distM = approxMetricDistM([lng, lat], buf.clickCoordinates)
      if (distM <= (buf.searchRadiusM || siteSearchRadiusM.value)) {
        if (isCoordsInsideBufferRegions([lng, lat], buf)) {
          void handlePlaceSiteInBuffer({ lng, lat })
        } else {
          sitePickHint.value = '此处已被建筑/水体/居住区占用，请在蓝色可建空地内点击选择落点'
        }
        return
      }
    }
    // 无缓冲区或点击在当前缓冲区之外 → 在新位置生成新的探索缓冲区（不自动固定站点）
    void runAtlasBufferScan({ lng, lat, refit: true, preservePlacedPin: false })
  }

  // 第二步：用户在蓝色可建空地内亲手点击选择新增站点精确位置（默认落点后直达 3D 局部勘探小界面）
  async function handlePlaceSiteInBuffer({ lng, lat, region = null, open3d = true }) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
    sitePickController?.abort()
    const controller = new AbortController()
    sitePickController = controller
    sitePickOperation.value = 'place'
    sitePickError.value = ''
    sitePickHint.value = ''

    const targetRegion = activeRegionId.value
    try {
      const scenarioKey = `${dayType.value}_${timePeriod.value}`
      const result = await evaluateSiteSelectionPoint({
        lng,
        lat,
        radiusM: siteSearchRadiusM.value,
        stationClearanceM: siteStationClearanceM.value,
        maxLandPricePerM2: siteMaxLandPricePerM2.value,
        pinExact: true,
        stationConfig: siteStationConfig.value,
        scenarioKey,
        region: targetRegion,
        signal: controller.signal,
      })
      if (controller.signal.aborted || targetRegion !== activeRegionId.value) return

      const buf = siteBufferZone.value
      const stagedSet = new Set(siteStagedCandidateIds.value)
      const keptStagedCustom = siteCustomCandidates.value.filter(c => stagedSet.has(c.id))
      const usedCodes = new Set(keptStagedCustom.map(c => c.code))
      let seq = 1
      while (usedCodes.has(`P${seq}`)) seq += 1
      const code = `P${seq}`
      const candidateId = `custom_${code}_${Date.now()}`
      const placeName = result.nearbyParking
        ? result.nearbyParking.name
        : (result.snappedRoadName
          ? `${result.snappedRoadName}自选空地`
          : (result.gridId ? `${result.gridId} 自选空地` : '自选空地落点'))

      const pinnedCandidate = {
        id: candidateId,
        code,
        zoneId: result.zoneId || buf?.zoneId || DISTRICT_ALL_ZONE_ID,
        zoneCode: `${activeRegionMeta.value?.name || '当前'}全区`,
        rawId: candidateId,
        name: `${placeName}（自选落点）`,
        shortName: `自选 ${code} · ${placeName}`,
        address: `${result.snappedRoadName || '片区道路'}旁自选空地（${Number(lng).toFixed(4)}°E, ${Number(lat).toFixed(4)}°N）`,
        sourceType: 'custom_map_pick',
        sourceLabel: '蓝区自选落点',
        gridId: result.gridId || region?.gridId || buf?.gridId || null,
        clickCoordinates: buf?.clickCoordinates || [lng, lat],
        coordinates: result.coordinates || [lng, lat],
        searchRadiusM: buf?.searchRadiusM || siteSearchRadiusM.value,
        stationClearanceM: siteStationClearanceM.value,
        remoteSensingStats: buf?.remoteSensingStats || null,
        activeConstraints: buf?.activeConstraints || null,
        nearbyCarriers: result.nearbyCarriers || null,
        searchAreaKm2: buf?.searchAreaKm2 || 0,
        buildableAreaKm2: buf?.buildableAreaKm2 || 0,
        buildableSharePct: buf?.buildableSharePct || 0,
        buildableRegionCount: buf?.buildableRegionCount || 0,
        buildableGeometry: buf?.buildableGeometry || null,
        contourRegions: buf?.contourRegions || [],
        stationConfig: result.stationConfig || siteStationConfig.value,
        landUseContext: result.landUseContext || region?.landUseContext || '综合用地',
        estimatedLandPricePerM2: result.estimatedLandPricePerM2 ?? region?.estimatedLandPricePerM2 ?? null,
        landPriceTier: result.landPriceTier || region?.landPriceTier || null,
        estimatedLandCostWan: result.estimatedLandCostWan ?? null,
        estimatedTotalCostWan: result.estimatedTotalCostWan ?? null,
        costPerformanceLabel: result.costPerformanceLabel || null,
        costPerformanceScore: result.costPerformanceScore ?? null,
        parkingsInBuildableCount: result.parkingsInBuildableCount || 0,
        snapDistM: result.snapDistM,
        snappedRoadName: result.snappedRoadName,
        feasible: result.feasible !== false,
        blockReasons: result.blockReasons || [],
        feasibilityChecks: buf?.feasibilityChecks || result.checks || [],
        nearbyParking: result.nearbyParking || null,
        nearestExistingStation: result.nearestExistingStation || null,
        defaultChecklist: {
          parking: result.nearbyParking ? 'passed' : 'pending',
          land: 'pending',
          roadAccess: result.feasible !== false ? 'passed' : 'blocked',
          power: 'pending',
        },
      }

      siteCustomCandidates.value = [pinnedCandidate, ...keptStagedCustom]
      const nextCustomTravel = {}
      for (const c of keptStagedCustom) {
        if (siteCustomTravelById.value[c.id]) {
          nextCustomTravel[c.id] = siteCustomTravelById.value[c.id]
        }
      }
      nextCustomTravel[candidateId] = { scenarioKey, minutes: result.travelMinutes || {} }
      siteCustomTravelById.value = nextCustomTravel
      if (scenarioKey !== siteScenarioKey.value && siteFetchController) {
        void refreshCustomCandidateForScenario(siteScenarioKey.value, siteFetchController.signal)
      }
      siteSelectedContourRegion.value = null
      siteSelectedCandidateId.value = candidateId
      siteInspectedImpact.value = null
      siteDrawerOpen.value = true
      if (pinnedCandidate.feasible && siteStagedCandidateIds.value.length === 0) {
        siteActivePlanKey.value = `only_${candidateId}`
      }
      if (open3d && Array.isArray(pinnedCandidate.coordinates) && pinnedCandidate.coordinates.length >= 2) {
        site3dPreviewOpen.value = true
      }
    } catch (error) {
      if (controller.signal.aborted || error?.name === 'AbortError') return
      sitePickError.value = error?.message || '自选空地落点评估失败，请重试'
    } finally {
      if (sitePickController === controller) {
        sitePickController = null
        sitePickOperation.value = ''
      }
    }
  }

  function handleCancelSiteConfig() {
    sitePendingPickCoords.value = null
  }

  async function handleConfirmSiteConfig({ lng, lat, radiusM, stationConfig }) {
    sitePendingPickCoords.value = null
    if (radiusM) {
      siteSearchRadiusM.value = Math.max(250, Math.min(2500, Math.round(Number(radiusM) || 1000)))
    }
    if (stationConfig) {
      siteStationConfig.value = computeStationConfigMetrics(stationConfig)
    }
    await runAtlasBufferScan({ lng, lat, refit: true, preservePlacedPin: false })
  }

  // 第一步：点击地图或「圈选缓冲」仅生成探索缓冲区与蓝色可建空地，不自动固定新增站点，交由用户在空地内自由落点
  async function runAtlasBufferScan({ lng, lat, refit = true, preservePlacedPin = false }) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return

    sitePickController?.abort()
    const controller = new AbortController()
    sitePickController = controller
    sitePickOperation.value = 'scan'
    sitePickError.value = ''
    sitePickHint.value = ''

    const targetRegion = activeRegionId.value
    try {
      const scenarioKey = `${dayType.value}_${timePeriod.value}`
      const result = await evaluateSiteSelectionPoint({
        lng,
        lat,
        radiusM: siteSearchRadiusM.value,
        stationClearanceM: siteStationClearanceM.value,
        maxLandPricePerM2: siteMaxLandPricePerM2.value,
        pinExact: false,
        stationConfig: siteStationConfig.value,
        scenarioKey,
        region: targetRegion,
        signal: controller.signal,
      })
      if (controller.signal.aborted || targetRegion !== activeRegionId.value) return

      const nextBuffer = {
        id: `buffer_${Date.now()}`,
        clickCoordinates: result.clickCoordinates || [lng, lat],
        coordinates: result.coordinates || [lng, lat],
        searchRadiusM: result.searchRadiusM || siteSearchRadiusM.value,
        stationClearanceM: result.stationClearanceM || siteStationClearanceM.value,
        remoteSensingStats: result.remoteSensingStats || null,
        activeConstraints: result.activeConstraints || null,
        searchAreaKm2: result.searchAreaKm2 || 0,
        buildableAreaKm2: result.buildableAreaKm2 || 0,
        buildableSharePct: result.buildableSharePct || 0,
        buildableRegionCount: result.buildableRegionCount || 0,
        buildableGeometry: result.buildableGeometry || null,
        contourRegions: result.contourRegions || [],
        stationConfig: result.stationConfig || siteStationConfig.value,
        landUseContext: result.landUseContext || '综合用地',
        estimatedLandPricePerM2: result.estimatedLandPricePerM2 ?? null,
        zoneId: result.zoneId || DISTRICT_ALL_ZONE_ID,
        zoneCode: `${activeRegionMeta.value?.name || '当前'}全区`,
        gridId: result.gridId || null,
        feasible: result.feasible,
        feasibilityChecks: result.checks || [],
        blockReasons: result.blockReasons || [],
      }

      siteBufferZone.value = nextBuffer
      siteSelectedContourRegion.value = null
      sitePickMode.value = false
      if (refit) {
        siteBufferFitKey.value = `${lng.toFixed(4)}_${lat.toFixed(4)}_${siteSearchRadiusM.value}`
      }

      const stagedSet = new Set(siteStagedCandidateIds.value)
      const existingPin = preservePlacedPin
        ? siteCustomCandidates.value.find(c => !stagedSet.has(c.id)) || siteCustomCandidates.value[0]
        : null
      if (existingPin && isCoordsInsideBufferRegions(existingPin.coordinates, nextBuffer)) {
        // 参数微调后原自选落点仍在蓝色可建空地内：保留落点并同步刷新评估（不重复弹出 3D 窗口）
        void handlePlaceSiteInBuffer({
          lng: existingPin.coordinates[0],
          lat: existingPin.coordinates[1],
          open3d: false,
        })
      } else {
        // 首次生成缓冲区或参数收紧导致原落点不可建：仅清空未入方案的临时落点，保留已加入当前方案的自选站点
        const keptCustom = siteCustomCandidates.value
          .filter(c => stagedSet.has(c.id))
          .map(c => ({ ...c, clickCoordinates: null, contourRegions: [], buildableGeometry: null }))
        siteCustomCandidates.value = keptCustom
        const keptTravel = {}
        for (const c of keptCustom) {
          if (siteCustomTravelById.value[c.id]) {
            keptTravel[c.id] = siteCustomTravelById.value[c.id]
          }
        }
        siteCustomTravelById.value = keptTravel
        if (siteStagedCandidateIds.value.length > 0) {
          siteActivePlanKey.value = 'staged_current'
        } else if (siteActivePlanKey.value.startsWith('only_custom_')) {
          siteActivePlanKey.value = ''
        }
        if (!preservePlacedPin) {
          siteDrawerOpen.value = false
        }
        sitePickHint.value = nextBuffer.feasible
          ? (preservePlacedPin && existingPin
            ? '筛选条件收紧后原落点不再可建，请在蓝色可建空地内重新选点'
            : '已生成缓冲区，请点击地图蓝色可建空地自由选择新站位置')
          : `半径 ${nextBuffer.searchRadiusM}m 内暂无满足条件的可建空地，请调整参数或点击其他区域`
      }
    } catch (error) {
      if (controller.signal.aborted || error?.name === 'AbortError') return
      sitePickError.value = error?.message || '缓冲区可建性扫描失败，请重试'
    } finally {
      if (sitePickController === controller) {
        sitePickController = null
        sitePickOperation.value = ''
      }
    }
  }

  function handleRemoveCustomCandidate(candidateId) {
    siteCustomCandidates.value = siteCustomCandidates.value.filter(c => c.id !== candidateId)
    if (siteStagedCandidateIds.value.includes(candidateId)) {
      siteStagedCandidateIds.value = siteStagedCandidateIds.value.filter(id => id !== candidateId)
    }
    const nextTravel = { ...siteCustomTravelById.value }
    delete nextTravel[candidateId]
    siteCustomTravelById.value = nextTravel
    siteSelectedContourRegion.value = null
    if (siteCustomCandidates.value.length === 0) {
      siteContourViewMode.value = 'vector'
    }
    if (siteSelectedCandidateId.value === candidateId) {
      siteSelectedCandidateId.value = siteZoneCandidates.value[0]?.id || ''
    }
    if (siteStagedCandidateIds.value.length > 0) {
      siteActivePlanKey.value = 'staged_current'
    } else if (siteActivePlanKey.value === 'staged_current' || siteActivePlanKey.value === `only_${candidateId}` || siteActivePlanKey.value.startsWith('combo_')) {
      siteActivePlanKey.value = ''
    }
    siteInspectedImpact.value = null
  }

  function handleSelectContourRegion({ candidateId, region }) {
    if (!region) return
    if (candidateId) siteSelectedCandidateId.value = candidateId
    siteSelectedContourRegion.value = region
    siteDrawerOpen.value = true
    if (Array.isArray(region.centerWgs84) && region.centerWgs84.length >= 2) {
      site3dPreviewOpen.value = true
    }
  }

  function handleClearContourRegion() {
    siteSelectedContourRegion.value = null
  }

  function handleChangeSiteContourViewMode(nextMode) {
    if (['satellite', 'terrain3d', 'vector'].includes(nextMode)) {
      siteContourViewMode.value = nextMode
    }
  }

  function handleSiteKeydown(event) {
    const tag = event.target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
    if (activeTab.value === 'inbox') return
    if (
      event.key === 'Escape'
      && !event.defaultPrevented
      && activeTab.value === 'sites'
      && !site3dPreviewOpen.value
      && !sitePlansModalOpen.value
      && !sitePendingPickCoords.value
      && siteHasSavedRange.value
    ) {
      handleClearSiteBuffer()
    }
  }

  // 局部 1km 3D 实景踏勘目标站点：优先采用当前高亮可建地块中心，其次当前候选站，再次局域锚点
  const site3dPreviewCandidate = computed(() => {
    const region = siteSelectedContourRegion.value
    if (Array.isArray(region?.centerWgs84) && region.centerWgs84.length >= 2) {
      return {
        code: region.label || '地块',
        shortName: `${region.gridId || '魏都区'} · ${region.label || '可建地块'}`,
        name: `${region.gridId || '魏都区'} · ${region.label || '可建地块'}`,
        coordinates: region.centerWgs84,
      }
    }
    if (siteSelectedCandidate.value?.coordinates) {
      return siteSelectedCandidate.value
    }
    const impact = siteLocalHexImpact.value
    if (Array.isArray(impact?.anchorCoords) && impact.anchorCoords.length >= 2) {
      return {
        code: impact.anchorCode || 'P1',
        shortName: `${impact.anchorGridId || '魏都区'} 拟建站`,
        name: `${impact.anchorGridId || '魏都区'} 拟建站`,
        coordinates: impact.anchorCoords,
      }
    }
    return null
  })

  function handleOpenSite3DPreview() {
    if (!site3dPreviewCandidate.value?.coordinates) return
    site3dPreviewOpen.value = true
  }

  function handleToggleSite3DPreview() {
    if (site3dPreviewOpen.value) {
      site3dPreviewOpen.value = false
      return
    }
    if (!site3dPreviewCandidate.value?.coordinates) return
    site3dPreviewOpen.value = true
  }

  function syncActivePlanToCandidate(cand) {
    if (!cand || cand.feasible === false) return
    // 若当前方案中已暂存多站/已选站点，浏览其他站点详情时不覆盖当前方案，方便继续多选比较
    if (siteStagedCandidateIds.value.length > 0) return
    const onlyKey = `only_${cand.id}`
    if (siteComparisonPlans.value.some(p => p.key === onlyKey)) {
      siteActivePlanKey.value = onlyKey
    }
  }

  function handleSelectSiteCandidate(candidateId) {
    if (!candidateId) return
    pendingSitingJump.value = null
    siteSelectedCandidateId.value = candidateId
    siteSelectedContourRegion.value = null
    siteInspectedImpact.value = null
    siteDrawerOpen.value = true
    const cand = siteZoneCandidates.value.find(c => c.id === candidateId)
    if (cand) {
      syncActivePlanToCandidate(cand)
      demandMapRef.value?.focusSiteCandidate?.(cand)
      if (Array.isArray(cand.coordinates) && cand.coordinates.length >= 2) {
        site3dPreviewOpen.value = true
      }
    }
  }

  function handleFocusSiteCandidate(candidate) {
    if (!candidate) return
    pendingSitingJump.value = null
    siteSelectedCandidateId.value = candidate.id
    siteSelectedContourRegion.value = null
    siteInspectedImpact.value = null
    siteDrawerOpen.value = true
    syncActivePlanToCandidate(candidate)
    demandMapRef.value?.focusSiteCandidate?.(candidate)
    if (Array.isArray(candidate.coordinates) && candidate.coordinates.length >= 2) {
      site3dPreviewOpen.value = true
    }
  }

  function handleFocusSiteCompareLocation(payload) {
    if (!payload?.coordinates) return
    demandMapRef.value?.focusSiteLocation?.(payload.coordinates, {
      zoom: payload.zoom ?? 16.2,
    })
  }

  async function handleFocusNearestSubstation(coordinates) {
    if (!Array.isArray(coordinates) || coordinates.length < 2) return
    await demandMapRef.value?.focusNearestSubstation?.(coordinates)
    syncSiteLayerStateFromMap()
  }

  function handleToggleStageCandidate(candidateId) {
    if (!candidateId) return
    const cand = siteZoneCandidates.value.find(c => c.id === candidateId)
    if (!cand || cand.feasible === false) return

    const exists = siteStagedCandidateIds.value.includes(candidateId)
    if (exists) {
      const nextIds = siteStagedCandidateIds.value.filter(id => id !== candidateId)
      siteStagedCandidateIds.value = nextIds
      if (nextIds.length > 0) {
        siteActivePlanKey.value = 'staged_current'
      } else {
        const onlyKey = `only_${candidateId}`
        siteActivePlanKey.value = siteComparisonPlans.value.some(p => p.key === onlyKey) ? onlyKey : ''
      }
    } else {
      siteStagedCandidateIds.value = [...siteStagedCandidateIds.value, candidateId]
      siteActivePlanKey.value = 'staged_current'
    }
  }

  function handleClearStagedPlan() {
    siteStagedCandidateIds.value = []
    const currentId = siteSelectedCandidate.value?.id
    if (currentId && siteComparisonPlans.value.some(p => p.key === `only_${currentId}`)) {
      siteActivePlanKey.value = `only_${currentId}`
    } else {
      siteActivePlanKey.value = ''
    }
  }

  function handleUpdateSiteChecklist({ candidateId, dimensionKey, nextStatus }) {
    if (!candidateId || !dimensionKey) return
    const prev = siteChecklistByCandidateId.value[candidateId] || {}
    siteChecklistByCandidateId.value = {
      ...siteChecklistByCandidateId.value,
      [candidateId]: { ...prev, [dimensionKey]: nextStatus },
    }
  }

  async function handleExportSitePlan(format = 'json') {
    if (!sitePlanStatus.value.hasResult) return
    if (format === 'md' || format === 'pdf') {
      const draft = siteCurrentPlanDraft.value
      if (!draft) return
      const reportOpts = {
        regionName: activeRegionMeta.value?.name || activeRegionId.value,
        planTitle: `${draft.scenarioLabel || ''} · ${sitePlanStatus.value.label || '选址规划方案'}`,
        financeDecision: siteDecisionImpact.value,
      }
      if (format === 'pdf') {
        // 在用户点击手势内同步打开空白窗口，再按需加载报告模块，避免弹窗拦截并缩小首屏主包
        const popup = typeof window !== 'undefined' ? window.open('', '_blank', 'width=960,height=840') : null
        if (!popup) {
          sitePickError.value = '浏览器拦截了 PDF 打印窗口，请允许当前站点弹窗后重试'
          return
        }
        try {
          const { openPrintablePdfAssessmentReport } = await import('../models/siteReportBuilder.js')
          openPrintablePdfAssessmentReport(draft, { ...reportOpts, popup })
        } catch (err) {
          try { popup.close() } catch {}
          sitePickError.value = err?.message || '评估报告模块加载失败，请稍后重试'
        }
        return
      }
      try {
        const { downloadMarkdownAssessmentReport } = await import('../models/siteReportBuilder.js')
        downloadMarkdownAssessmentReport(draft, reportOpts)
      } catch (err) {
        sitePickError.value = err?.message || '评估报告模块加载失败，请稍后重试'
      }
      return
    }

    const payload = buildSiteExportPayload({
      scenarioMetadata: siteScenarioData.value?.metadata,
      zone: siteActiveZone.value,
      dayType: dayType.value,
      timePeriod: timePeriod.value,
      maxStations: siteMaxStations.value,
      activePlan: siteActivePlan.value,
      greedyResult: siteGreedyResult.value,
      candidates: siteZoneCandidates.value,
      checklistByCandidateId: siteChecklistByCandidateId.value,
    })
    const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], {
      type: 'application/json;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `chargelink-site-plan-${siteActiveZone.value?.id || 'zone'}-${dayType.value}-${timePeriod.value}.json`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  watch(
    [activeTab, dayType, timePeriod, authState, activeRegionId, regionRevision],
    ([nextTab, , , nextAuth], [prevTab, , , prevAuth]) => {
      if (nextAuth !== 'authenticated') return
      if (availableRegions.value.length === 0) {
        void loadAvailableRegions()
      }
      if (nextTab === 'sites') {
        if (restoredScenario && restoredScenario === rawSiteScenarioData.value) return
        // 只复用当前已完成的同地区、同时段情景。换区会清空缓存，失败后仍可重试。
        const cached = siteScenarioCache.get(`${activeRegionId.value}::${siteScenarioKey.value}`)
        const returning = prevTab !== nextTab && prevAuth === nextAuth
        const canReuse = cached && cached === rawSiteScenarioData.value && !siteLoading.value && !siteError.value
        if (returning && canReuse && !siteCustomCandidates.value.length) return
        void loadSiteSelectionData()
      } else {
        if (nextTab === 'demand' && !siteScenarioData.value) {
          void loadSiteSelectionData()
        }
        sitePendingPickCoords.value = null
        site3dPreviewOpen.value = false
        siteContourViewMode.value = 'vector'
      }
    },
    { immediate: true },
  )

  // 同一组合 8 情景全时段校验（按需触发，复用 siteScenarioCache，自动取消旧请求）
  const siteEightScenarioData = shallowRef(null)
  const siteEightScenarioLoading = ref(false)
  const siteEightScenarioError = ref('')
  let eightScenarioController = null

  function cancelEightScenarioCheck() {
    eightScenarioController?.abort()
    eightScenarioController = null
    siteEightScenarioLoading.value = false
  }

  async function handleRunEightScenarioCheck() {
    const candidates = sitePlanCandidates.value
    const zone = siteActiveZone.value
    if (!zone || candidates.length === 0) return
    cancelEightScenarioCheck()
    const controller = new AbortController()
    eightScenarioController = controller
    siteEightScenarioLoading.value = true
    siteEightScenarioError.value = ''
    const regionId = activeRegionId.value
    const candidateKey = JSON.stringify(candidates.map(c => c.id))
    try {
      const entries = await Promise.all(PLAN_FINANCE_SCENARIOS.map(async ({ key }) => {
        const cacheKey = `${regionId}::${key}`
        let data = siteScenarioCache.get(cacheKey)
        if (!data) {
          data = await fetchSiteSelectionScenario(key, { region: regionId, signal: controller.signal })
          if (!controller.signal.aborted && regionId === activeRegionId.value) {
            siteScenarioCache.set(cacheKey, data)
          }
        }
        const travelMinutes = { ...data.candidateTravelMinutes }
        for (const cand of candidates) {
          if (cand.sourceType !== 'custom_map_pick') continue
          const cached = siteCustomTravelById.value[cand.id]
          if (cached?.scenarioKey === key) {
            travelMinutes[cand.id] = cached.minutes
          }
        }
        return [key, { gridBaselines: data.gridBaselines, candidateTravelMinutes: travelMinutes }]
      }))
      if (controller.signal.aborted || regionId !== activeRegionId.value) return
      siteEightScenarioData.value = {
        regionId,
        candidateKey,
        scenariosByKey: Object.fromEntries(entries),
      }
    } catch (error) {
      if (controller.signal.aborted) return
      siteEightScenarioError.value = error?.message || '8 情景全时段校验拉取失败'
    } finally {
      if (eightScenarioController === controller) {
        siteEightScenarioLoading.value = false
        eightScenarioController = null
      }
    }
  }

  const siteEightScenarioCheck = computed(() => {
    const zone = siteActiveZone.value
    const candidates = sitePlanCandidates.value
    if (!zone || candidates.length === 0) return null
    const candidateKey = JSON.stringify(candidates.map(c => c.id))
    let scenariosByKey = null
    if (siteEightScenarioData.value?.regionId === activeRegionId.value && siteEightScenarioData.value?.candidateKey === candidateKey) {
      scenariosByKey = siteEightScenarioData.value.scenariosByKey
    } else if (planFinanceRoutes.value?.status === 'ready' && planFinanceRoutes.value?.candidateKey === planFinanceCandidateKey.value) {
      scenariosByKey = planFinanceRoutes.value.scenarios
    } else {
      const partial = {}
      for (const { key } of PLAN_FINANCE_SCENARIOS) {
        const cached = siteScenarioCache.get(`${activeRegionId.value}::${key}`)
        if (cached) {
          partial[key] = {
            gridBaselines: cached.gridBaselines,
            candidateTravelMinutes: cached.candidateTravelMinutes,
          }
        }
      }
      if (Object.keys(partial).length > 0) scenariosByKey = partial
    }
    if (!scenariosByKey) return null

    const demandSnapshot = siteAnalysis.value?.demandSnapshot || null
    const details = demandSnapshot?.detailsByGridId instanceof Map ? demandSnapshot.detailsByGridId : null
    const demandByScenario = {}
    for (const { key, dayType: scDay, timePeriod: scPeriod } of PLAN_FINANCE_SCENARIOS) {
      const map = {}
      if (details) {
        for (const gid of zone.gridIds || []) {
          const detail = details.get(gid)
          const starts = detail ? getGridChargingStartsByPeriod(detail, scDay, { vehicleScaleFactor: demandSnapshot.vehicleScaleFactor }) : null
          const val = starts?.[scPeriod]
          if (typeof val === 'number' && Number.isFinite(val)) {
            map[gid] = val
          } else if (scDay === dayType.value && scPeriod === timePeriod.value && Number.isFinite(siteDemandByGridId.value?.[gid])) {
            map[gid] = siteDemandByGridId.value[gid]
          }
        }
      }
      demandByScenario[key] = map
    }

    return evaluatePlanAcrossScenarios({
      selectedCandidateIds: candidates.map(c => c.id),
      candidates: siteZoneCandidates.value,
      zoneGridIds: zone.gridIds || [],
      scenariosByKey,
      demandByScenario,
      twoStepAccessByScenario: { [siteScenarioKey.value]: siteTwoStepAccess.value },
      resourceByCandidateId: siteCandidateResources.value,
      sitingMode: siteSitingMode.value,
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
    })
  })

  function resolvePendingSitingJump(pending, candidates) {
    if (!pending) return
    pendingSitingJump.value = null
    const matched = findJumpTargetCandidate(candidates, {
      focusGridId: pending.focusGridId,
      coordinates: pending.coordinates,
    })
    if (matched?.candidate) {
      siteSelectedCandidateId.value = matched.candidate.id
      siteSelectedContourRegion.value = null
      siteInspectedImpact.value = null
      siteDrawerOpen.value = true
      syncActivePlanToCandidate(matched.candidate)
      if (matched.matchType === 'nearby') {
        const candLabel = matched.candidate.name || matched.candidate.code || matched.candidate.id
        sitePickHint.value = pending.presetLabel
          ? `已定位 ${pending.targetName}，选中约 ${matched.distanceM}m 处候选「${candLabel}」 · 预置${pending.presetLabel}`
          : `已定位 ${pending.targetName}，选中约 ${matched.distanceM}m 处候选「${candLabel}」`
      }
      demandMapRef.value?.focusSiteCandidate?.(matched.candidate)
      return
    }
    if (pending.coordinates) {
      demandMapRef.value?.focusSiteCandidate?.({ coordinates: pending.coordinates })
    }
  }

  // 冷启动或切换时段从需求/服务页直达选址时，等情景候选加载完成后再精准选中并打开详情抽屉
  watch(
    [pendingSitingJump, siteLoading, siteError, siteZoneCandidates, activeTab],
    ([pending, loading, error, candidates, tab]) => {
      if (!pending) return
      if (tab !== 'sites' || pending.regionEpoch !== regionEpoch.value) {
        pendingSitingJump.value = null
        return
      }
      if (loading) return
      if (error && !rawSiteScenarioData.value) {
        pendingSitingJump.value = null
        return
      }
      if (!rawSiteScenarioData.value) return
      resolvePendingSitingJump(pending, candidates)
    },
  )

  // 跨模块带参数直达新增选址：同步日型/时段、预置推荐站型与快慢充通道、定位目标网格或过载老站周边
  function handleJumpToSitingWithParams(params = {}) {
    if (!params || typeof params !== 'object') {
      selectTab('sites')
      return
    }
    if (params.dayType === 'weekday' || params.dayType === 'weekend') {
      dayType.value = params.dayType
    }
    if (typeof params.timePeriod === 'string' && params.timePeriod) {
      changeTimePeriod(params.timePeriod)
    }

    const rec = params.recommendedChannel || params.recommendedStationType || ''
    let presetLabel = ''
    if (rec === 'dc_fast' || rec === 'dc') {
      siteAccessChannel.value = 'dc'
      siteStationConfig.value = computeStationConfigMetrics({ tier: 'standard', gunCount: 10, gunPowerKw: 120 })
      presetLabel = '直流快充站（10 枪 120kW）'
    } else if (rec === 'ac_slow' || rec === 'ac') {
      siteAccessChannel.value = 'ac'
      siteStationConfig.value = computeStationConfigMetrics({ tier: 'ac_community', gunCount: 12, gunPowerKw: 7 })
      presetLabel = '交流慢充站（12 枪 7kW）'
    } else if (rec === 'mixed') {
      siteAccessChannel.value = 'combined'
      siteStationConfig.value = computeStationConfigMetrics({ tier: 'mixed_standard', gunCount: 12, gunPowerKw: 120 })
      presetLabel = '交直流混合站（6 快 + 6 慢）'
    } else {
      siteAccessChannel.value = 'combined'
    }

    const focusGridId = params.focusGridId ? String(params.focusGridId) : ''
    siteActiveBlankSpotGridId.value = focusGridId
    const isOpsRetrofit = params.source === 'ops_retrofit'
    const targetName = focusGridId
      ? `网格 ${focusGridId}`
      : (params.focusStationName
        ? (isOpsRetrofit ? `运维复核站「${params.focusStationName}」周边` : `过载站「${params.focusStationName}」周边`)
        : '目标片区')
    sitePickHint.value = isOpsRetrofit
      ? `已定位 ${targetName} · 可评估老站改造扩容或周边补点`
      : (presetLabel
        ? `已定位 ${targetName} · 预置${presetLabel}`
        : `已定位 ${targetName}，可查看周边候选或发起圈选`)

    const coords = Array.isArray(params.coordinates)
      && params.coordinates.length >= 2
      && Number.isFinite(Number(params.coordinates[0]))
      && Number.isFinite(Number(params.coordinates[1]))
      ? [Number(params.coordinates[0]), Number(params.coordinates[1])]
      : null

    const jumpTask = {
      focusGridId,
      focusStationId: params.focusStationId ? String(params.focusStationId) : '',
      focusStationName: params.focusStationName || '',
      coordinates: coords,
      targetName,
      presetLabel,
      regionEpoch: regionEpoch.value,
    }
    pendingSitingJump.value = jumpTask

    siteMapMode.value = 'demand_gap'
    siteLeftIslandOpen.value = true
    selectTab('sites')

    nextTick(() => {
      if (pendingSitingJump.value !== jumpTask || activeTab.value !== 'sites') return
      if (!siteLoading.value && rawSiteScenarioData.value) {
        resolvePendingSitingJump(jumpTask, siteZoneCandidates.value)
        return
      }
      // 冷启动或情景切换加载中：先将相机飞往目标点，待候选就绪由 watcher 自动选中并打开详情抽屉
      if (coords) {
        demandMapRef.value?.focusSiteCandidate?.({ coordinates: coords })
      }
    })
  }

  function cancelSiteRequests() {
    cancelPlanRestore()
    cancelEightScenarioCheck()
    greedySitingController?.abort()
    greedySitingController = null
    siteFetchSeq += 1
    siteLoading.value = false
    siteDistrictBuildableLoading.value = false
    siteFetchController?.abort()
    siteFetchController = null
    sitePickController?.abort()
    sitePickController = null
    siteDistrictBuildableController?.abort()
    siteDistrictBuildableController = null
    sitePickOperation.value = ''
  }

  function resetForRegionChange() {
    cancelSiteRequests()
    // 民意快照不按地区分片；仅在切区打断读写时重新核对，不重放保存请求。
    const reloadSuggestions = siteSuggestionsVisible.value && (siteSuggestionsLoading.value || siteSuggestionSaving.value)
    cancelSuggestionRequests()
    if (reloadSuggestions) void loadSiteSuggestions()
    siteScenarioCache.clear()
    siteEightScenarioData.value = null
    siteEightScenarioError.value = ''
    sitePickError.value = ''
    sitePickHint.value = ''
    siteError.value = ''
    siteDistrictBuildableError.value = ''
    rawSiteScenarioData.value = null
    siteDistrictBuildable.value = null
    siteInspectedImpact.value = null
    siteCustomCandidates.value = []
    siteCustomTravelById.value = {}
    site3dPreviewOpen.value = false
    handleResetSitePlan()
  }

  function resetForLogout() {
    pendingSitingJump.value = null
    siteCurtainOpen.value = false
    site3dPreviewOpen.value = false
    sitePendingPickCoords.value = null
    sitePlansModalOpen.value = false
    siteInspectedImpact.value = null
  }

  function dispose() {
    cancelSiteRequests()
    clearSiteSuggestions()
  }

  return {
    siteLeftIslandOpen, siteLayerState, siteRailLayerState, siteLoading, siteActiveZoneId,
    siteMaxStations, siteChecklistByCandidateId, siteStagedCandidateIds, siteDrawerOpen,
    siteInspectedImpact, site3dPreviewOpen, sitePlansModalOpen, siteSuggestionsVisible,
    siteSuggestionsPayload, siteSuggestionsLoading, siteSuggestionsError, siteSuggestionSaving,
    siteSuggestionSaveError, selectedSiteSuggestion, sitePlansInitialTab, openPlansOrImportModal,
    siteDrawerRef, siteSearchRadiusM, siteStationClearanceM, siteMaxLandPricePerM2, siteStationConfig,
    siteMaxBudgetWan, siteMaxTransformerKva, siteMaxQueueMinutes, siteLandMode, siteFinanceAssumptions,
    siteConstraintComparison, siteAnnualizedSocialCostCurve, siteIncludeOptionalGridLoss, handleToggleOptionalGridLoss,
    siteSitingMode, siteHighDemandPercentile, siteAccessChannel, siteTwoStepAccess, siteHasLongDiscount,
    isAllPeriodLocked, allPeriodJensenSensitivity,
    handleChangeSiteSitingMode, handleChangeSiteHighDemandPercentile, handleChangeSiteAccessChannel,
    handleUpdateSiteFinanceAssumptions, handleResetSiteFinanceAssumptions, siteCurtainOpen,
    sitePickingLoading, sitePickError, sitePickHint, sitePendingPickCoords, siteSelectedContourRegion,
    siteContourViewMode, siteScenarioKey, siteReliabilityNotice, siteNeedsRoutes, planFinanceRetry,
    siteMapMode, siteScenarioSummary, siteAnalysis, siteBufferCandidate, siteHasSavedRange,
    siteOptimalRanking, siteZoneCandidates, siteGapAnalysis, siteMergedTravelMinutes, siteExactResult, siteSolverComparison, siteRejectedCandidates,
    siteDefaultPriorityFocus, siteActiveBlankSpotGridId,
    siteComparisonPlans, siteStagedLabels, siteActivePlan, sitePlanCandidates, handleToggleSiteDemandHex,
    handleToggleSiteSubstations, handleToggleSiteStations,
    handleToggleSitePoiVisible, handleToggleSitePoiCategory, handleToggleSiteSuggestions,
    handleSelectSiteSuggestion, handleCloseSiteSuggestionDetail, handleSaveSiteSuggestionProgress,
    sitePlanStatus, siteSelectedCandidate, siteSelectedPlotSurvey, sitePendingEpcSurveys,
    siteSelectedCandidateImpact, sitePostImpact, sitePlanSingleImpact, sitePlanStationRelief,
    sitePlanInvestment, siteActivePlanSpatialImpact, profileWorkspaceSummary, siteCurrentPlanDraft,
    siteLocalHexImpact, siteCurtainEnabled, siteDecisionImpact,
    siteEightScenarioCheck, siteEightScenarioLoading, siteEightScenarioError, handleRunEightScenarioCheck,
    handleJumpToSitingWithParams,
    handleToggleSiteCurtain, siteShowRightDrawer, siteSelectedNearbyCarriers, siteMapPayload,
    handleSelectSiteZone, handleToggleSiteIndex, handleChangeSiteMaxStations, handleGenerateSitePlan,
    handleSelectSitePlan, restoreMessage, restoreController, cancelPlanRestore, handleApplySavedPlan,
    handleClearSiteBuffer, handleScanBlankSpot, handleFocusGapGrid, handleChangeSiteSearchRadius,
    handleChangeSiteStationClearance, handleChangeSiteMaxLandPrice, handleSelectStationTier,
    handleChangeSiteStationConfig, handleApplyPlotSurvey, handlePromoteEpcSurvey,
    handleResetSpatialFilters, handleChangeSiteMaxBudgetWan, handleChangeSiteMaxTransformerKva,
    handleChangeSiteMaxQueueMinutes, handleResetSolverConstraints, handleOpenSiteParamsTab,
    handlePickSitePoint, handlePlaceSiteInBuffer, handleCancelSiteConfig, handleConfirmSiteConfig,
    runAtlasBufferScan, handleRemoveCustomCandidate, handleSelectContourRegion, handleClearContourRegion,
    handleChangeSiteContourViewMode, site3dPreviewCandidate, handleOpenSite3DPreview, handleToggleSite3DPreview,
    handleSelectSiteCandidate, handleFocusSiteCandidate, handleFocusSiteCompareLocation,
    handleFocusNearestSubstation, handleToggleStageCandidate, handleClearStagedPlan,
    handleUpdateSiteChecklist, handleExportSitePlan, resetForRegionChange, resetForLogout, dispose,
  }
}
