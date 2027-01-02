<script setup>
import { proxyRefs } from 'vue'
import { createAsyncPanel } from '../../../shared/layout/asyncPanel.js'
import SiteLeftIsland from './SiteLeftIsland.vue'
import SiteCandidateDrawer from './SiteCandidateDrawer.vue'
import SiteBottomDock from './SiteBottomDock.vue'

const SiteStationConfigModal = createAsyncPanel(() => import('./SiteStationConfigModal.vue'), { title: '站型配置弹窗', variant: 'overlay' })
const SiteLocal3DModal = createAsyncPanel(() => import('./SiteLocal3DModal.vue'), { title: '3D 局部踏勘弹窗', variant: 'overlay' })
const SiteSuggestionDetailCard = createAsyncPanel(() => import('./SiteSuggestionDetailCard.vue'), { title: '市民建站建议详情', variant: 'overlay' })

const props = defineProps({
  site: { type: Object, required: true },
  serviceMapContext: { type: Object, required: true },
  activeRegionMeta: Object,
  activeRegionId: String,
  isDarkTheme: Boolean,
  map3DConfig: Object,
  dayType: String,
  analysisHour: Number,
  collabMapOverlayPayload: Object,
  hideBottomDock: { type: Boolean, default: false },
  hideCandidateDrawer: { type: Boolean, default: false },
  autoCollapsed3d: { type: Boolean, default: false },
  focusedStation3d: { type: Object, default: null },
})
const emit = defineEmits(['expand-3d-left'])
// 工作台与 App 同寿命。抽屉保留原始 ref，供打开参数页时在 nextTick 后访问实例。
const { siteDrawerRef } = props.site
const state = proxyRefs(props.site)

function handleExpand3DSiteLeft() {
  state.siteLeftIslandOpen = true
  emit('expand-3d-left')
}
</script>

<template>
  <button
    v-if="autoCollapsed3d && focusedStation3d"
    type="button"
    class="site3d-collapsed-pill"
    aria-label="展开新增选址左栏（单站锁定）"
    @click="handleExpand3DSiteLeft"
  >
    <span class="s3p-dot" :style="{ backgroundColor: focusedStation3d.color || '#10b981' }" aria-hidden="true"></span>
    <strong class="s3p-name" :title="focusedStation3d.name">{{ focusedStation3d.name }}</strong>
    <span class="s3p-meta">在充 {{ focusedStation3d.occupiedGuns }} / 空闲 {{ focusedStation3d.freeGuns }}</span>
    <span class="s3p-chevron" aria-hidden="true">›</span>
  </button>

  <SiteLeftIsland
    :open="state.siteLeftIslandOpen && !autoCollapsed3d"
    :plan-status="state.sitePlanStatus"
    :boundary-geojson="serviceMapContext.boundaryGeojson"
    :hex-grid-geojson="state.siteAnalysis?.hexGrid"
    :stations="serviceMapContext.stations"
    :buffer-candidate="state.siteBufferCandidate"
    :impact-source-coords="state.sitePlanCandidates[0]?.coordinates || null"
    :buffer-scanning="state.sitePickingLoading"
    :buffer-error="state.sitePickError"
    :buffer-hint="state.sitePickHint"
    :buffer-radius-m="state.siteSearchRadiusM"
    :max-land-price-per-m2="state.siteMaxLandPricePerM2"
    :selected-contour-region-id="state.siteSelectedContourRegion?.regionId || ''"
    :candidates="state.siteZoneCandidates"
    :gap-analysis="state.siteGapAnalysis"
    :two-step-access="state.siteTwoStepAccess"
    :candidate-travel-minutes="state.siteMergedTravelMinutes"
    :selected-candidate-id="state.siteSelectedCandidate?.id || ''"
    :active-blank-spot-grid-id="state.siteActiveBlankSpotGridId || state.siteDefaultPriorityFocus?.gridId || ''"
    :staged-candidate-ids="state.siteStagedCandidateIds"
    :best-candidate-id="state.siteOptimalRanking.bestCandidateId || ''"
    :post-impact="state.sitePlanSingleImpact"
    :spatial-impact="state.siteActivePlanSpatialImpact"
    :reliability-notice="state.siteReliabilityNotice"
    :has-long-discount="state.siteHasLongDiscount"
    :epc-quick-surveys="state.sitePendingEpcSurveys"
    :loading="state.siteLoading"
    :region-label="activeRegionMeta ? `${String(activeRegionMeta.city || '').replace(/市$/, '')}${activeRegionMeta.city ? ' · ' : ''}${activeRegionMeta.name}` : '许昌 · 魏都区'"
    @scan-point="state.handlePickSitePoint"
    @clear-buffer="state.handleClearSiteBuffer"
    @select-contour-region="state.handleSelectContourRegion"
    @place-in-region="({ region }) => region?.centerWgs84 && state.handlePlaceSiteInBuffer({ lng: region.centerWgs84[0], lat: region.centerWgs84[1], region })"
    @select-candidate="state.handleFocusSiteCandidate"
    @focus-gap-grid="state.handleFocusGapGrid"
    @toggle-stage-candidate="state.handleToggleStageCandidate"
    @clear-staged-plan="state.handleClearStagedPlan"
    @open-site-plans="state.openPlansOrImportModal('plans')"
    @open-params-tab="state.handleOpenSiteParamsTab"
    @promote-epc-survey="state.handlePromoteEpcSurvey"
    @close="state.siteLeftIslandOpen = false"
  />

  <SiteCandidateDrawer
    v-if="state.siteShowRightDrawer && !hideCandidateDrawer"
    ref="siteDrawerRef"
    :impact="state.siteSelectedCandidateImpact"
    :post-impact="state.sitePostImpact"
    :decision-impact="state.siteDecisionImpact"
    :land-mode="state.siteLandMode"
    :checklist-override="state.siteSelectedCandidate ? state.siteChecklistByCandidateId[state.siteSelectedCandidate.id] : null"
    :contour-region="state.siteSelectedContourRegion"
    :contour-view-mode="state.siteContourViewMode"
    :station-config="state.siteStationConfig"
    :nearby-carriers="state.siteSelectedNearbyCarriers"
    :buffer-radius-m="state.siteSearchRadiusM"
    :buffer-station-clearance-m="state.siteStationClearanceM"
    :max-land-price-per-m2="state.siteMaxLandPricePerM2"
    :max-budget-wan="state.siteMaxBudgetWan"
    :max-transformer-kva="state.siteMaxTransformerKva"
    :max-queue-minutes="state.siteMaxQueueMinutes"
    :siting-mode="state.siteSitingMode"
    :high-demand-percentile="state.siteHighDemandPercentile"
    :access-channel="state.siteAccessChannel"
    :rejected-candidates="state.siteRejectedCandidates"
    :solver-comparison="state.siteSolverComparison"
    :constraint-comparison="state.siteConstraintComparison"
    :is-best="Boolean(state.siteOptimalRanking.bestCandidateId && state.siteSelectedCandidateImpact?.candidate?.id === state.siteOptimalRanking.bestCandidateId)"
    :staged-candidate-ids="state.siteStagedCandidateIds"
    :inspected-impact="state.siteInspectedImpact"
    :plot-survey="state.siteSelectedPlotSurvey"
    :two-step-access="state.siteTwoStepAccess"
    :active-blank-spot-grid-id="state.siteActiveBlankSpotGridId || state.siteDefaultPriorityFocus?.gridId || ''"
    :candidates="state.siteZoneCandidates"
    :candidate-travel-minutes="state.siteMergedTravelMinutes"
    @select-candidate="state.handleFocusSiteCandidate"
    @close="state.siteDrawerOpen = false; state.siteInspectedImpact = null"
    @clear-inspected-impact="state.siteInspectedImpact = null"
    @clear-contour-region="state.handleClearContourRegion"
    @change-contour-view-mode="state.handleChangeSiteContourViewMode"
    @toggle-stage-candidate="state.handleToggleStageCandidate"
    @remove-custom-candidate="state.handleRemoveCustomCandidate"
    @update-checklist="state.handleUpdateSiteChecklist"
    @select-station-tier="state.handleSelectStationTier"
    @change-station-config="state.handleChangeSiteStationConfig"
    @change-land-mode="mode => { state.siteLandMode = mode }"
    @change-buffer-radius="state.handleChangeSiteSearchRadius"
    @change-station-clearance="state.handleChangeSiteStationClearance"
    @change-max-land-price="state.handleChangeSiteMaxLandPrice"
    @reset-spatial-filters="state.handleResetSpatialFilters"
    @change-max-budget-wan="state.handleChangeSiteMaxBudgetWan"
    @change-max-transformer-kva="state.handleChangeSiteMaxTransformerKva"
    @change-max-queue-minutes="state.handleChangeSiteMaxQueueMinutes"
    @reset-solver-constraints="state.handleResetSolverConstraints"
    @change-siting-mode="state.handleChangeSiteSitingMode"
    @change-high-demand-percentile="state.handleChangeSiteHighDemandPercentile"
    @change-access-channel="state.handleChangeSiteAccessChannel"
    @open-3d-preview="state.handleOpenSite3DPreview"
    @focus-location="state.handleFocusSiteCompareLocation"
    @focus-nearest-substation="state.handleFocusNearestSubstation"
    @apply-plot-survey="state.handleApplyPlotSurvey"
  />

  <SiteBottomDock
    v-if="!hideBottomDock"
    :plan-status="state.sitePlanStatus"
    :plans="state.siteComparisonPlans"
    :active-plan="state.siteActivePlan"
    :local-impact="state.siteLocalHexImpact"
    :spatial-impact="state.siteActivePlanSpatialImpact"
    :station-relief="state.sitePlanStationRelief"
    :investment="state.sitePlanInvestment"
    :decision-impact="state.siteDecisionImpact"
    :preview3d-open="state.site3dPreviewOpen"
    :preview3d-enabled="Boolean(state.site3dPreviewCandidate?.coordinates)"
    :day-type="dayType"
    :boundary-geojson="serviceMapContext.boundaryGeojson"
    :hex-grid-geojson="state.siteAnalysis?.hexGrid"
    :stations="serviceMapContext.stations"
    :candidates="state.siteZoneCandidates"
    :max-stations="state.siteMaxStations"
    :has-right-drawer="state.siteShowRightDrawer"
    :inspected-impact="state.siteInspectedImpact"
    :solver-comparison="state.siteSolverComparison"
    :constraint-comparison="state.siteConstraintComparison"
    :annualized-social-cost-curve="state.siteAnnualizedSocialCostCurve"
    :include-optional-grid-loss="state.siteIncludeOptionalGridLoss"
    :exact-result="state.siteExactResult"
    :rejected-candidates="state.siteRejectedCandidates"
    :selected-candidate="state.siteSelectedCandidate"
    :finance-assumptions="state.siteFinanceAssumptions"
    :eight-scenario-check="state.siteEightScenarioCheck"
    :eight-scenario-loading="state.siteEightScenarioLoading"
    :eight-scenario-error="state.siteEightScenarioError"
    @select-plan="key => { state.siteInspectedImpact = null; state.handleSelectSitePlan(key) }"
    @generate-plan="state.handleGenerateSitePlan"
    @retry-finance="state.planFinanceRetry++"
    @run-eight-scenario-check="state.handleRunEightScenarioCheck"
    @change-max-stations="state.handleChangeSiteMaxStations"
    @focus-location="state.handleFocusSiteCompareLocation"
    @open-3d-preview="state.handleToggleSite3DPreview"
    @inspect-impact="payload => { state.siteInspectedImpact = payload }"
    @update-finance-assumptions="state.handleUpdateSiteFinanceAssumptions"
    @reset-finance-assumptions="state.handleResetSiteFinanceAssumptions"
    @toggle-optional-grid-loss="state.handleToggleOptionalGridLoss"
  />

  <p
    v-if="state.siteSuggestionsVisible && (state.siteSuggestionsLoading || state.siteSuggestionsError)"
    class="site-suggestions-notice"
    :class="{ 'is-error': Boolean(state.siteSuggestionsError) && !state.siteSuggestionsLoading }"
    role="status"
  >
    {{ state.siteSuggestionsLoading ? '正在加载市民建站建议（民意参考层）…' : state.siteSuggestionsError }}
  </p>

  <div v-if="state.selectedSiteSuggestion" class="site-suggestion-card-slot">
    <SiteSuggestionDetailCard
      :suggestion="state.selectedSiteSuggestion"
      :summary="state.siteSuggestionsPayload || {}"
      :saving="state.siteSuggestionSaving"
      :error="state.siteSuggestionSaveError"
      @close="state.handleCloseSiteSuggestionDetail"
      @save-progress="state.handleSaveSiteSuggestionProgress"
    />
  </div>

  <SiteStationConfigModal
    v-if="Boolean(state.sitePendingPickCoords)"
    :open="Boolean(state.sitePendingPickCoords)"
    :coords="state.sitePendingPickCoords"
    :initial-radius-m="state.siteSearchRadiusM"
    :has-saved-range="state.siteHasSavedRange"
    @confirm="state.handleConfirmSiteConfig"
    @cancel="state.handleCancelSiteConfig"
  />

  <SiteLocal3DModal
    v-if="state.site3dPreviewOpen"
    :open="state.site3dPreviewOpen"
    :candidate="state.site3dPreviewCandidate"
    :station-config="state.siteStationConfig"
    :local-impact="state.siteLocalHexImpact"
    :post-impact="state.sitePostImpact"
    :decision-impact="state.siteDecisionImpact"
    :land-mode="state.siteLandMode"
    :checklist-override="state.site3dPreviewCandidate ? state.siteChecklistByCandidateId[state.site3dPreviewCandidate.id] : null"
    :nearby-carriers="state.siteSelectedNearbyCarriers"
    :buffer-station-clearance-m="state.siteStationClearanceM"
    :max-land-price-per-m2="state.siteMaxLandPricePerM2"
    :max-budget-wan="state.siteMaxBudgetWan"
    :max-transformer-kva="state.siteMaxTransformerKva"
    :max-queue-minutes="state.siteMaxQueueMinutes"
    :siting-mode="state.siteSitingMode"
    :high-demand-percentile="state.siteHighDemandPercentile"
    :access-channel="state.siteAccessChannel"
    :rejected-candidates="state.siteRejectedCandidates"
    :solver-comparison="state.siteSolverComparison"
    :stations="serviceMapContext.stations"
    :boundary-geojson="serviceMapContext.boundaryGeojson"
    :dark-theme="isDarkTheme"
    :radius-m="state.siteSearchRadiusM"
    :region-id="activeRegionId"
    :map3d-config="map3DConfig"
    :day-type="dayType"
    :active-hour="analysisHour"
    :open-fault-reports="collabMapOverlayPayload.openFaultReports"
    @close="state.site3dPreviewOpen = false"
    @select-station-tier="state.handleSelectStationTier"
    @change-station-config="state.handleChangeSiteStationConfig"
    @change-land-mode="mode => { state.siteLandMode = mode }"
    @change-buffer-radius="state.handleChangeSiteSearchRadius"
    @change-station-clearance="state.handleChangeSiteStationClearance"
    @change-max-land-price="state.handleChangeSiteMaxLandPrice"
    @reset-spatial-filters="state.handleResetSpatialFilters"
    @change-max-budget-wan="state.handleChangeSiteMaxBudgetWan"
    @change-max-transformer-kva="state.handleChangeSiteMaxTransformerKva"
    @change-max-queue-minutes="state.handleChangeSiteMaxQueueMinutes"
    @reset-solver-constraints="state.handleResetSolverConstraints"
    @update-checklist="state.handleUpdateSiteChecklist"
  />
</template>

<style scoped>
.site-suggestions-notice {
  position: absolute;
  top: var(--nav-float-offset, 70px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 26;
  margin: 0;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.09));
  background: var(--felt-surface-elevated, rgba(255, 255, 255, 0.96));
  box-shadow: var(--felt-shadow-sm, 0 4px 12px rgba(15, 23, 42, 0.1));
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary, #475569);
  white-space: nowrap;
  pointer-events: none;
}

.site-suggestions-notice.is-error {
  border-color: rgba(220, 38, 38, 0.32);
  color: var(--status-danger, #dc2626);
}

.site3d-collapsed-pill {
  position: absolute;
  top: var(--nav-float-offset, 60px);
  left: 64px;
  z-index: 24;
  height: 36px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.09));
  background: var(--felt-surface, rgba(252, 253, 255, 0.86));
  backdrop-filter: blur(18px);
  box-shadow: var(--felt-shadow-sm, 0 4px 14px rgba(15, 23, 42, 0.1));
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--text-primary, #0f172a);
  cursor: pointer;
}

.s3p-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.s3p-name {
  max-width: 148px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.s3p-meta {
  font-size: 10.5px;
  color: var(--text-secondary, #64748b);
}

.s3p-chevron {
  font-size: 14px;
  color: var(--text-secondary, #64748b);
}

:global(:root[data-theme="dark"]) .site3d-collapsed-pill {
  background: rgba(20, 26, 34, 0.9);
  border-color: rgba(148, 163, 184, 0.24);
  color: #f1f5f9;
}

:global(:root[data-theme="dark"]) .s3p-meta,
:global(:root[data-theme="dark"]) .s3p-chevron {
  color: #94a3b8;
}

/* 民意详情卡停靠右侧，避开左侧工具轨与底部看板；关闭后不占用布局 */
.site-suggestion-card-slot {
  position: absolute;
  top: calc(var(--nav-float-offset, 60px) + 8px);
  right: 16px;
  z-index: 25;
  width: min(340px, calc(100vw - 32px));
}
</style>
