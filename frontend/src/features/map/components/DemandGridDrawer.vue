<script setup>
import { computed, defineAsyncComponent, onBeforeUnmount, ref, useId, watch } from 'vue'
import { usePanelWidthResize } from '../../../shared/composables/usePanelWidthResize.js'
import { useFloatingTooltip } from '../../../shared/composables/useFloatingTooltip.js'
import {
  DAY_TYPE_LABELS,
  evaluateGridDemandServiceBalance,
  evaluateGridDistrictRelativeMetrics,
  TIME_PERIOD_LABELS,
} from '../models/gridDemand.js'
import { classifyGridTemporalArchetype } from '../models/demandScenario.js'
import {
  findNearestSubstationInfo,
} from '../../sites/models/siteSelection.js'
import { POI_CATEGORIES } from '../models/poiLayers.js'
import {
  BUILDING_COLOR_MODES,
  BUILDING_PRESET_COLORS,
  CITY3D_MODEL_LAYER_ITEMS,
  createDefault3DConfig,
  merge3DConfig,
} from '../models/map3dStyle.js'

const Station3DDetailPanel = defineAsyncComponent(() => import('./Station3DDetailPanel.vue'))

// Atlas × Felt 风格「需求分析」右侧按需滑出网格详情抽屉（336px，自适应内容高度）：
// 1. 仅在选中六边形网格时于右侧滑出（不遮挡地图与右下角图例），集中呈现需求指数 Hero、核心 KPI、格内充电站清单与五类功能占比条；
// 2. 与左侧 DemandLeftIsland 保持统一的 Atlas × Felt 冷色调色板与雾化玻璃层级，并支持左边缘调宽。

const props = defineProps({
  selectedGrid: {
    type: Object,
    default: null,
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
  is3dMode: {
    type: Boolean,
    default: false,
  },
  activeTab: {
    type: String,
    default: 'demand',
  },
  map3dConfig: {
    type: Object,
    default: () => createDefault3DConfig(),
  },
  pitch3d: {
    type: Number,
    default: 56,
  },
  demandCurtainOpen: {
    type: Boolean,
    default: false,
  },
  demandGapSummary: {
    type: Object,
    default: null,
  },
  substationsGeojson: {
    type: [Object, Array],
    default: null,
  },
  scene3dContext: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits([
  'close',
  'focus-station',
  'hover-station',
  'select-grid-poi-category',
  'open-grid-analysis',
  'update-3d-config',
  'update-3d-pitch',
  'apply-3d-preset',
  'reset-3d-config',
  'select-3d-bay',
  'set-3d-top-view',
  'close-3d-station',
  'return-3d-district',
])

const focused3DStation = computed(() => (
  props.is3dMode ? (props.scene3dContext?.focusedStation || null) : null
))

// 进入 3D 时：有聚焦站优先进「站内信息」，无聚焦站默认「3D 设计」；2D 默认「格内信息」
const activeSubTab = ref(
  props.is3dMode
    ? (props.scene3dContext?.focusedStation ? 'station3d' : (props.selectedGrid ? 'grid' : 'design3d'))
    : 'grid',
)

function openGridDetails() {
  activeSubTab.value = 'grid'
}

defineExpose({ openGridDetails })

watch(
  () => props.is3dMode,
  (in3D) => {
    if (!in3D) {
      activeSubTab.value = 'grid'
    } else if (focused3DStation.value) {
      activeSubTab.value = 'station3d'
    } else {
      activeSubTab.value = !props.selectedGrid ? 'design3d' : 'grid'
    }
  },
)

watch(
  () => focused3DStation.value?.stationId || '',
  (nextStationId) => {
    if (!props.is3dMode) return
    if (nextStationId) {
      activeSubTab.value = 'station3d'
    } else if (activeSubTab.value === 'station3d') {
      activeSubTab.value = props.activeTab === 'demand' && props.selectedGrid ? 'grid' : 'design3d'
    }
  },
)

watch(
  () => props.selectedGrid?.gridId || '',
  (nextGridId) => {
    if (nextGridId && props.activeTab === 'demand' && !focused3DStation.value) {
      activeSubTab.value = 'grid'
    }
  },
)

const showSubTabBar = computed(() => (
  props.is3dMode && (Boolean(focused3DStation.value) || props.activeTab === 'demand')
))
const isShowing3DStationTab = computed(() => (
  props.is3dMode && Boolean(focused3DStation.value) && activeSubTab.value === 'station3d'
))
const isShowing3DTab = computed(() => (
  props.is3dMode && !isShowing3DStationTab.value && (activeSubTab.value === 'design3d' || props.activeTab !== 'demand')
))
const resolved3DConfig = computed(() => merge3DConfig(props.map3dConfig))
const activeBuildingModeDesc = computed(() => (
  BUILDING_COLOR_MODES.find(item => item.id === resolved3DConfig.value.buildingColorMode)?.description || ''
))

function patch3DConfig(patch) {
  emit('update-3d-config', patch)
}

function toggleModelLayer(layerKey) {
  const current = Boolean(resolved3DConfig.value.modelLayers?.[layerKey])
  patch3DConfig({
    modelLayers: {
      [layerKey]: !current,
    },
  })
}

function toggleHighlightZone(catId) {
  const next = resolved3DConfig.value.highlightedZoneId === catId ? '' : catId
  patch3DConfig({ highlightedZoneId: next })
}

// 左边缘调宽（复用共享单边拖拽组合式函数）
const {
  isResizing,
  panelStyle: drawerStyle,
  startWidthResize,
  resetWidth,
} = usePanelWidthResize({
  defaultWidth: 336,
  minWidth: 304,
  maxWidth: 448,
  edge: 'left',
})

const {
  tipText: trioTipText,
  tipStyle: trioTipStyle,
  showTip: showSharedTrioTip,
  hideTip: hideTrioTip,
} = useFloatingTooltip({ width: 240, delayMs: 260, gap: 10, topMin: 64, bottomReserve: 100 })

function getTrioTipCopy(key) {
  if (key === 'sat') {
    return summaryTrio.value.satLabel === '负荷率'
      ? '负荷率：本地 6h 需求占格内供给能力的比例；超过 100% 表示本地供给吃紧。'
      : '保障率：10 分钟车程内按截断高斯衰减加权计算的总供需匹配度（0–100%），存在快/慢充短板时会单独标注。'
  }
  if (key === 'gap') {
    return '缺口辆：10 分钟可达在服站点实际无法承接的剩余充电需求（辆），0.0 表示当前时段基本满足。'
  }
  return summaryTrio.value.reachLabel === '可达站'
    ? '可达站：从网格代表点出发，10 分钟情景车程内可达的在服公开充电站数量。'
    : '格内站：当前六边形边界内已登记的充电站数量。'
}

function showTrioTip(key, event) {
  showSharedTrioTip(key, event, getTrioTipCopy)
}

const demandIndex = computed(() => {
  const val = props.gridDetail?.demandIndex
  return typeof val === 'number' && Number.isFinite(val) ? val : null
})

const districtMean = computed(() => {
  const val = props.demandSnapshot?.districtMeanIndex
  return typeof val === 'number' && Number.isFinite(val) ? val : null
})

const diffFromMeanTone = computed(() => {
  if (demandIndex.value == null || districtMean.value == null) return 'neutral'
  const delta = demandIndex.value - districtMean.value
  if (Math.abs(delta) < 0.2) return 'neutral'
  return delta > 0 ? 'above' : 'below'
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

const relativeMetrics = computed(() => evaluateGridDistrictRelativeMetrics(props.gridDetail, props.demandSnapshot))
const temporalArchetype = computed(() => classifyGridTemporalArchetype(props.gridDetail, {
  dayType: props.dayType,
  vehicleScaleFactor: props.demandSnapshot?.vehicleScaleFactor ?? null,
}))
const demandServiceBalance = computed(() => {
  const gid = props.gridDetail?.gridId
  const cached = gid && props.demandGapSummary?.byGridId instanceof Map
    ? props.demandGapSummary.byGridId.get(gid)
    : null
  return cached || evaluateGridDemandServiceBalance(props.gridDetail, props.demandSnapshot)
})
const openRows = ref({ mix: false, relative: true, stations: true })
function toggleRow(key) {
  const next = !openRows.value[key]
  openRows.value = { ...openRows.value, [key]: next }
  if (!next) {
    if (key === 'relative') closeTip()
    if (key === 'stations') clearStationHover()
    if (key === 'mix') resetGridPoiCategory()
  }
}
const demandDecompositionRows = computed(() => {
  const rows = Array.isArray(props.gridDetail?.demandDecomposition) ? props.gridDetail.demandDecomposition : []
  return rows
    .filter(item => Number.isFinite(item?.vehicles) && item.vehicles > 0)
    .sort((a, b) => b.vehicles - a.vehicles)
})
const nearestSubstationInfo = computed(() => {
  const lng = props.selectedGrid?.centerLng
  const lat = props.selectedGrid?.centerLat
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || !props.substationsGeojson) return null
  return findNearestSubstationInfo([lng, lat], props.substationsGeojson)
})
const isAllPeriodLocked = computed(() => Boolean(
  demandServiceBalance.value?.isAllPeriodLocked || props.demandGapSummary?.isAllPeriodLocked,
))
const isAllPeriodPending = computed(() => Boolean(
  demandServiceBalance.value?.allPeriodPending || props.demandGapSummary?.allPeriodPending,
))
const activeAllPeriodMeta = computed(() => (
  demandServiceBalance.value?.allPeriodMeta || props.demandGapSummary?.allPeriodMeta || null
))
const shortDayPeriodLabel = computed(() => (
  `${DAY_TYPE_LABELS[props.dayType] || '工作日'}·${TIME_PERIOD_LABELS[props.timePeriod] || '上午'}`
))
const allPeriodShortText = computed(() => {
  const meta = activeAllPeriodMeta.value
  if (!meta) return '全时段综合'
  const valid = Number(meta.validScenarioCount ?? 0)
  const total = Number(meta.totalScenarioCount ?? 8)
  return valid < total ? `${valid}/${total} 情景加权` : `全 ${total} 情景加权`
})

function formatScenarioKeyLabel(key) {
  if (!key || typeof key !== 'string') return ''
  const idx = key.indexOf('_')
  if (idx <= 0) return key
  const day = key.slice(0, idx)
  const period = key.slice(idx + 1)
  const dayText = DAY_TYPE_LABELS[day] || day
  const periodText = TIME_PERIOD_LABELS[period] || period
  return `${dayText}·${periodText}`
}

const demandCard = computed(() => {
  const bal = demandServiceBalance.value
  if (isAllPeriodLocked.value) {
    if (isAllPeriodPending.value) {
      return {
        label: '全时段 6h 需求',
        title: '全时段综合需求基线加载中',
        value: '—',
        unit: '',
        sub: '正在加载全时段综合…',
        tone: 'neutral',
      }
    }
    const val = bal.demandVehicles != null ? bal.demandVehicles.toFixed(1) : '—'
    return {
      label: '全时段 6h 需求',
      title: `${allPeriodShortText.value}需求量（辆/6h）`,
      value: val,
      unit: bal.demandVehicles != null ? '辆' : '',
      sub: `${allPeriodShortText.value} · 辆/6h`,
      tone: 'neutral',
    }
  }
  const hasDemand = bal.demandVehicles != null
  return {
    label: `${shortDayPeriodLabel.value} 需求`,
    title: `${periodLabel.value} · 6h 需求量`,
    value: hasDemand ? bal.demandVehicles.toFixed(1) : '—',
    unit: hasDemand ? '辆' : '',
    sub: `热力 ${demandIndex.value != null ? demandIndex.value.toFixed(1) : '—'} · ${diffFromMeanText.value}`,
    tone: diffFromMeanTone.value,
  }
})

const supplyCard = computed(() => {
  const bal = demandServiceBalance.value
  if (isAllPeriodLocked.value) {
    if (isAllPeriodPending.value) {
      return {
        label: '全时段 10分承接',
        title: '全时段综合承接量加载中',
        value: '—',
        unit: '',
        sub: '正在加载全时段综合…',
        isMissing: true,
      }
    }
    const dcSat = bal.satDc != null ? `${Math.round(bal.satDc * 100)}%` : '—'
    const acSat = bal.satAc != null ? `${Math.round(bal.satAc * 100)}%` : '—'
    const hasServed = bal.servedVehicles != null
    return {
      label: '全时段 10分承接',
      title: `${allPeriodShortText.value} · 10 分钟网络实际承接量`,
      value: hasServed ? bal.servedVehicles.toFixed(1) : '待核',
      unit: hasServed ? '辆' : '',
      sub: `DC ${dcSat} · AC ${acSat}`,
      isMissing: !hasServed,
    }
  }

  const dcText = bal.dc?.capacityVehicles != null
    ? `${bal.dc.capacityVehicles.toFixed(1)}`
    : (bal.dc?.guns != null ? `${formatGunCount(bal.dc.guns)}枪` : '—')
  const acText = bal.ac?.capacityVehicles != null
    ? `${bal.ac.capacityVehicles.toFixed(1)}`
    : (bal.ac?.guns != null ? `${formatGunCount(bal.ac.guns)}枪` : '—')
  const sub = `DC ${dcText} · AC ${acText}`

  if (bal.capacityVehicles != null && (bal.capacityVehicles > 0 || bal.scope !== 'e2sfca_10min')) {
    return {
      label: bal.scope === 'e2sfca_10min' ? `${shortDayPeriodLabel.value} 供给` : '格内供给能力',
      title: `${periodLabel.value} · 格内 6h 供给能力`,
      value: bal.capacityVehicles.toFixed(1),
      unit: '辆',
      sub,
      isMissing: false,
    }
  }
  if (bal.scope === 'e2sfca_10min' && bal.servedVehicles != null) {
    return {
      label: '10 分钟承接',
      title: `${periodLabel.value} · 10 分钟路网承接`,
      value: bal.servedVehicles.toFixed(1),
      unit: '辆',
      sub,
      isMissing: false,
    }
  }
  if (bal.guns != null) {
    return {
      label: '格内有效枪',
      title: `${periodLabel.value} · 格内有效枪数`,
      value: formatGunCount(bal.guns),
      unit: '枪',
      sub,
      isMissing: false,
    }
  }
  return {
    label: '格内供给',
    title: '格内供给字段缺失',
    value: '待核',
    unit: '',
    sub: '枪数缺失（null ≠ 0）',
    isMissing: true,
  }
})
const summaryTrio = computed(() => {
  if (isAllPeriodPending.value) {
    return { satVal: '—', satLabel: '保障率', gapVal: '—', gapWarn: false, reachVal: '—', reachLabel: '可达站' }
  }
  const bal = demandServiceBalance.value
  const hasSat = bal.satisfaction != null
  const satVal = hasSat
    ? `${Math.round(bal.satisfaction * 100)}%`
    : (bal.capacityLoadPct != null ? `${bal.capacityLoadPct}%` : '—')
  const satLabel = hasSat ? '保障率' : '负荷率'
  const gapVal = bal.gapVehicles != null ? bal.gapVehicles.toFixed(1) : '—'
  const gapWarn = typeof bal.gapVehicles === 'number' && bal.gapVehicles > 0
  const useReachable = bal.scope === 'e2sfca_10min' && bal.reachableStationCount != null
  const reachVal = useReachable
    ? String(bal.reachableStationCount)
    : (stationCount.value != null ? String(stationCount.value) : '—')
  const reachLabel = useReachable ? '可达站' : '格内站'
  return { satVal, satLabel, gapVal, gapWarn, reachVal, reachLabel }
})
const substationRowText = computed(() => {
  const info = nearestSubstationInfo.value
  if (!info) return '暂无变电站数据'
  return `距 ${info.name} 约 ${info.distKm} km`
})
const relativeRowSummary = computed(() => {
  const ownersVal = relativeMetrics.value.owners.value
  const ownersStr = Number.isFinite(ownersVal) ? `${ownersVal.toFixed(1)} 车主` : '车主待算'
  const poiVal = props.gridDetail?.poiCount
  const poiStr = poiVal != null ? `${poiVal} POI` : 'POI 待算'
  return `${ownersStr} · ${poiStr}`
})
const stationCount = computed(() => relativeMetrics.value.pressure.stationCount)
const stationsReady = computed(() => stationCount.value != null)
const stationList = computed(() => stationsReady.value ? props.gridDetail.stations : [])

function formatGunCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const rounded = Number(value.toFixed(1))
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1)
}

function clearStationHover() {
  emit('hover-station', null)
}

watch([() => props.selectedGrid?.gridId, () => props.is3dMode, () => props.activeTab, activeSubTab], clearStationHover)
onBeforeUnmount(clearStationHover)

const metricNames = { owners: '估算车主', pressure: '站均服务压力' }
const scaleRanges = ['<0.7×', '0.7–1.2×', '1.2–1.8×', '≥1.8×']
const tipId = useId()
const tipRef = ref(null)
const activeTip = ref('')
const pinned = ref(false)
const tipMetric = computed(() => relativeMetrics.value[activeTip.value])
let tipAnchor = null
let leaveTimer = null

function formatMetric(value, unit, digits = 1) {
  return Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : '—'
}

function keepTipOpen() {
  clearTimeout(leaveTimer)
}

function closeTip() {
  keepTipOpen()
  activeTip.value = ''
  pinned.value = false
  tipAnchor = null
}

function showTip(event) {
  if (pinned.value && event.type === 'mouseenter') return
  if (event.currentTarget !== tipAnchor) pinned.value = false
  keepTipOpen()
  tipAnchor = event.currentTarget
  activeTip.value = tipAnchor.dataset.tip
}

function toggleTip(event) {
  if (pinned.value && tipAnchor === event.currentTarget) return closeTip()
  showTip(event)
  pinned.value = true
}

function scheduleTipClose() {
  if (pinned.value) return
  // 给指针留出跨越触发器与浮层间隙的时间；键盘焦点仍在时保持展开。
  keepTipOpen()
  leaveTimer = setTimeout(() => {
    if (!tipAnchor?.matches(':focus, :hover') && !tipRef.value?.matches(':hover')) closeTip()
  }, 140)
}

function closeOutsideTip(event) {
  if (!tipAnchor?.contains(event.target) && !tipRef.value?.contains(event.target)) closeTip()
}

function onTipKeydown(event) {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
  event.preventDefault()
  event.stopPropagation()
  closeTip()
}

function positionTip() {
  const tip = tipRef.value
  if (!tip || !tipAnchor) return
  const anchor = tipAnchor.getBoundingClientRect()
  const scroll = tipAnchor.closest('.drawer-scroll')?.getBoundingClientRect()
  if (!scroll || anchor.bottom <= scroll.top || anchor.top >= scroll.bottom) return closeTip()

  const { width, height } = tip.getBoundingClientRect()
  const gap = 8
  const rightLimit = document.documentElement.clientWidth - width - gap
  const bottomLimit = document.documentElement.clientHeight - height - gap
  // 优先放在抽屉左边，避免遮住同组其它指标；空间不足再向下或向上翻转。
  let left = scroll.left - width - gap
  let top = (anchor.top + anchor.bottom - height) / 2
  if (left < gap) {
    left = anchor.left
    top = anchor.bottom + gap <= bottomLimit ? anchor.bottom + gap : anchor.top - height - gap
  }
  tip.style.left = `${Math.max(gap, Math.min(left, rightLimit))}px`
  tip.style.top = `${Math.max(gap, Math.min(top, bottomLimit))}px`
}

watch([() => props.selectedGrid?.gridId, () => props.activeTab, isShowing3DTab], () => {
  closeTip()
  hideTrioTip()
})
watch(activeTip, (key, _, onCleanup) => {
  if (!key || !tipRef.value) return
  positionTip()
  if (!tipAnchor) return
  const observer = new ResizeObserver(positionTip)
  observer.observe(tipRef.value)
  observer.observe(tipAnchor)
  window.addEventListener('resize', positionTip)
  window.addEventListener('scroll', positionTip, true)
  document.addEventListener('click', closeOutsideTip, true)
  document.addEventListener('pointerdown', closeOutsideTip, true)
  document.addEventListener('focusin', closeOutsideTip, true)
  document.addEventListener('keydown', onTipKeydown, true)
  onCleanup(() => {
    observer.disconnect()
    window.removeEventListener('resize', positionTip)
    window.removeEventListener('scroll', positionTip, true)
    document.removeEventListener('click', closeOutsideTip, true)
    document.removeEventListener('pointerdown', closeOutsideTip, true)
    document.removeEventListener('focusin', closeOutsideTip, true)
    document.removeEventListener('keydown', onTipKeydown, true)
  })
}, { flush: 'post' })
onBeforeUnmount(closeTip)

const hoveredCatId = ref('')
const activePoiCategoryId = ref('')
const canSelectGridPoi = computed(() => (
  props.activeTab === 'demand' && !props.is3dMode && activeSubTab.value === 'grid'
  && Boolean(props.selectedGrid?.gridId) && props.selectedGrid.gridId === props.gridDetail?.gridId
))

function toggleGridPoiCategory(cat) {
  if (!canSelectGridPoi.value || !(cat.poiCount > 0)) return
  activePoiCategoryId.value = activePoiCategoryId.value === cat.id ? '' : cat.id
  emit('select-grid-poi-category', activePoiCategoryId.value)
}

function resetGridPoiCategory() {
  hoveredCatId.value = ''
  activePoiCategoryId.value = ''
  emit('select-grid-poi-category', '')
}

watch([
  () => props.selectedGrid?.gridId, () => props.gridDetail?.pois,
  () => props.activeTab, () => props.is3dMode, activeSubTab,
], resetGridPoiCategory)
watch(() => props.demandCurtainOpen, (open) => {
  if (open) resetGridPoiCategory()
})
onBeforeUnmount(resetGridPoiCategory)

const totalPoiInBreakdown = computed(() => {
  const rows = props.gridDetail?.categoryBreakdown || []
  if (rows.some(row => !Number.isFinite(row.count))) return null
  return rows.reduce((sum, row) => sum + row.count, 0)
})

const categoryBreakdown = computed(() => {
  const rows = props.gridDetail?.categoryBreakdown || []
  const total = totalPoiInBreakdown.value
  return rows.map(row => {
    const poiCount = Number.isFinite(row.count) ? row.count : null
    const poiSharePct = total > 0 && poiCount != null ? (poiCount / total) * 100 : null
    return { ...row, poiCount, poiSharePct }
  })
})

const activeCategorySegments = computed(() => (
  categoryBreakdown.value.filter(cat => cat.poiCount > 0)
))

const previewCategory = computed(() => (
  categoryBreakdown.value.find(cat => cat.id === (hoveredCatId.value || activePoiCategoryId.value))
))

const periodLabel = computed(() => (
  `${DAY_TYPE_LABELS[props.dayType] || '工作日'} · ${TIME_PERIOD_LABELS[props.timePeriod] || '上午'}`
))
</script>

<template>
  <aside
    class="grid-drawer"
    :class="{ 'is-resizing': isResizing, 'is-3d-mode': props.is3dMode }"
    :style="drawerStyle"
    :aria-label="isShowing3DTab ? '3D 建筑外观设计抽屉' : '选中六边形网格需求详情抽屉'"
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
        <template v-if="isShowing3DStationTab && focused3DStation">
          <div class="drawer-title-row">
            <span class="hex-chip is-3d">站内信息</span>
            <span class="dom-badge">{{ focused3DStation.totalGuns }} 枪</span>
          </div>
          <p class="drawer-sub">
            {{ props.scene3dContext?.summary?.hourLabel ? `情景 ${props.scene3dContext.summary.hourLabel}` : periodLabel }}
          </p>
        </template>
        <template v-else-if="isShowing3DTab">
          <div class="drawer-title-row">
            <span class="hex-chip is-3d">3D 设计</span>
            <span class="dom-badge">{{ props.activeTab === 'demand' ? '建筑融合' : '建筑外观' }}</span>
          </div>
          <p class="drawer-sub">
            {{ props.activeTab === 'demand' ? '建筑鲜明度表需求大小，地面扇形表功能占比' : '调节全城 3D 建筑物着色样式' }}
          </p>
        </template>
        <template v-else-if="props.selectedGrid">
          <div class="drawer-title-row">
            <span class="hex-chip">
              <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <path d="M7 1.6 12 4.5v5L7 12.4 2 9.5v-5L7 1.6Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
              </svg>
              <span>{{ props.selectedGrid.gridId }}</span>
            </span>
            <span class="dom-text">{{ props.gridDetail?.dominantZone?.label || '功能均衡区' }}</span>
          </div>
          <p class="drawer-sub">
            {{ rankText }}
            <template v-if="isAllPeriodLocked"> · {{ allPeriodShortText }}</template>
            <template v-else-if="temporalArchetype">
              · <span :title="`${temporalArchetype.label}（白昼 ${temporalArchetype.daySharePct}% / 夜间 ${temporalArchetype.nightSharePct}% · 峰值 ${String(temporalArchetype.peakHour).padStart(2, '0')}:00）：${temporalArchetype.advice}`">{{ temporalArchetype.label }}</span>
            </template>
            <template v-else> · {{ periodLabel }}</template>
          </p>
        </template>
        <template v-else>
          <div class="drawer-title-row">
            <span class="hex-chip">格内信息</span>
          </div>
          <p class="drawer-sub">未选中六边形网格</p>
        </template>
      </div>
      <div class="drawer-head-right">
        <span
          v-if="!isShowing3DStationTab && !isShowing3DTab && props.selectedGrid"
          class="balance-tag"
          :class="`is-${demandServiceBalance.tone}`"
        >
          {{ demandServiceBalance.tagLabel }}
        </span>
        <button
          type="button"
          class="drawer-close-btn"
          aria-label="关闭右侧侧边栏"
          title="关闭"
          @click="emit('close')"
        >
          ×
        </button>
      </div>
    </header>

    <!-- 进入 3D 界面时，在同一个侧边栏顶部提供极简 Tab 切换：3D 设计 | 站内信息（或格内信息） -->
    <div v-if="showSubTabBar" class="drawer-tab-bar" role="tablist" aria-label="右侧侧边栏切换">
      <button
        type="button"
        role="tab"
        class="drawer-tab-btn"
        :class="{ 'is-active': activeSubTab === 'design3d' }"
        :aria-selected="activeSubTab === 'design3d'"
        @click="activeSubTab = 'design3d'"
      >
        3D 设计
      </button>
      <button
        v-if="focused3DStation"
        type="button"
        role="tab"
        class="drawer-tab-btn"
        :class="{ 'is-active': activeSubTab === 'station3d' }"
        :aria-selected="activeSubTab === 'station3d'"
        @click="activeSubTab = 'station3d'"
      >
        站内信息
      </button>
      <button
        v-else
        type="button"
        role="tab"
        class="drawer-tab-btn"
        :class="{ 'is-active': activeSubTab === 'grid' }"
        :aria-selected="activeSubTab === 'grid'"
        @click="activeSubTab = 'grid'"
      >
        格内信息
        <span v-if="props.selectedGrid?.gridId" class="tab-grid-tag">{{ props.selectedGrid.gridId }}</span>
      </button>
    </div>

    <!-- Tab C：3D 单站近景「站内信息」（独立组件，避免继续撑大 DemandGridDrawer） -->
    <div v-if="isShowing3DStationTab && focused3DStation" class="drawer-scroll">
      <Station3DDetailPanel
        :station="focused3DStation"
        :bays="props.scene3dContext?.focusedAllBays || []"
        :selected-item="props.scene3dContext?.selectedItem || null"
        :cutaway-active="Boolean(props.scene3dContext?.cutawayActive)"
        :simulation-active="Boolean(props.scene3dContext?.simulationActive)"
        :has-placement="Boolean(props.scene3dContext?.hasPlacement)"
        :hour-label="props.scene3dContext?.summary?.hourLabel || ''"
        @select-bay="payload => emit('select-3d-bay', payload)"
        @set-top-view="emit('set-3d-top-view')"
        @restore-building="emit('close-3d-station')"
        @return-district="emit('return-3d-district')"
      />
    </div>

    <!-- Tab A：3D 设计面板（建筑外观 + 饼盘高亮 + 建模文件图层 + 视角光照） -->
    <div v-else-if="isShowing3DTab" class="drawer-scroll design3d-scroll">
      <!-- 1. 建筑物外观与配色 -->
      <section class="design3d-card">
        <div class="design3d-head">
          <h3 class="section-title">建筑外观与配色</h3>
          <label class="design3d-toggle">
            <input
              type="checkbox"
              :checked="resolved3DConfig.modelLayers.buildings"
              @change="toggleModelLayer('buildings')"
            />
            <span>显示</span>
          </label>
        </div>

        <div class="design3d-seg is-2col" role="radiogroup" aria-label="建筑物配色模式">
          <button
            v-for="mode in BUILDING_COLOR_MODES"
            :key="mode.id"
            type="button"
            class="design3d-seg-btn"
            :class="{ 'is-active': resolved3DConfig.buildingColorMode === mode.id }"
            :disabled="!resolved3DConfig.modelLayers.buildings"
            @click="patch3DConfig({ buildingColorMode: mode.id })"
          >
            {{ mode.label }}
          </button>
        </div>

        <p v-if="activeBuildingModeDesc" class="design3d-note">{{ activeBuildingModeDesc }}</p>

        <div
          v-if="resolved3DConfig.buildingColorMode === 'custom' && resolved3DConfig.modelLayers.buildings"
          class="design3d-color-row"
        >
          <div class="design3d-swatches">
            <button
              v-for="preset in BUILDING_PRESET_COLORS"
              :key="preset.id"
              type="button"
              class="design3d-swatch"
              :class="{ 'is-active': resolved3DConfig.buildingCustomColor.toLowerCase() === preset.color.toLowerCase() }"
              :style="{ backgroundColor: preset.color }"
              :title="preset.label"
              :aria-label="`建筑颜色：${preset.label}`"
              @click="patch3DConfig({ buildingCustomColor: preset.color })"
            />
          </div>
          <label class="design3d-picker" title="自定义建筑颜色">
            <input
              type="color"
              :value="resolved3DConfig.buildingCustomColor"
              @input="patch3DConfig({ buildingCustomColor: $event.target.value })"
            />
            <span>{{ resolved3DConfig.buildingCustomColor }}</span>
          </label>
        </div>

        <label class="design3d-slider">
          <span>楼高倍率</span>
          <input
            type="range"
            min="0.5"
            max="2.4"
            step="0.1"
            :disabled="!resolved3DConfig.modelLayers.buildings"
            :value="resolved3DConfig.buildingHeightFactor"
            @input="patch3DConfig({ buildingHeightFactor: Number($event.target.value) })"
          />
          <strong>{{ Number(resolved3DConfig.buildingHeightFactor).toFixed(1) }}×</strong>
        </label>

        <label class="design3d-slider">
          <span>建筑透明</span>
          <input
            type="range"
            min="0.3"
            max="1"
            step="0.02"
            :disabled="!resolved3DConfig.modelLayers.buildings"
            :value="resolved3DConfig.buildingOpacity"
            @input="patch3DConfig({ buildingOpacity: Number($event.target.value) })"
          />
          <strong>{{ Math.round(resolved3DConfig.buildingOpacity * 100) }}%</strong>
        </label>

        <label class="design3d-check-row">
          <input
            type="checkbox"
            :checked="resolved3DConfig.landmarkOriginalColor"
            :disabled="!resolved3DConfig.modelLayers.landmarks"
            @change="patch3DConfig({ landmarkOriginalColor: $event.target.checked })"
          />
          <span>14 座魏都区特色地标保留建模原色</span>
        </label>
      </section>

      <!-- 2. 地面功能饼盘与交互高亮 -->
      <section v-if="props.activeTab === 'demand'" class="design3d-card">
        <div class="design3d-head">
          <h3 class="section-title">地面功能饼盘</h3>
          <label class="design3d-toggle">
            <input
              type="checkbox"
              :checked="resolved3DConfig.groundSectorsVisible"
              @change="patch3DConfig({ groundSectorsVisible: $event.target.checked })"
            />
            <span>显示</span>
          </label>
        </div>

        <p class="design3d-note">
          点击地图任一饼盘可高亮该格；点下方功能区色标可高亮全城对应扇形与建筑
        </p>

        <div class="design3d-zone-pills" role="group" aria-label="点击高亮对应功能区">
          <button
            v-for="cat in POI_CATEGORIES"
            :key="cat.id"
            type="button"
            class="design3d-zone-pill"
            :class="{
              'is-active': resolved3DConfig.highlightedZoneId === cat.id,
              'is-dimmed': resolved3DConfig.highlightedZoneId && resolved3DConfig.highlightedZoneId !== cat.id,
            }"
            :title="resolved3DConfig.highlightedZoneId === cat.id ? `取消高亮${cat.label}` : `在地图高亮${cat.label}功能区`"
            @click="toggleHighlightZone(cat.id)"
          >
            <span class="design3d-dot" :style="{ backgroundColor: cat.color }" />
            <span>{{ cat.label }}</span>
          </button>
          <button
            v-if="resolved3DConfig.highlightedZoneId"
            type="button"
            class="design3d-clear-pill"
            @click="patch3DConfig({ highlightedZoneId: '' })"
          >
            全部
          </button>
        </div>

        <label class="design3d-slider">
          <span>柔和度</span>
          <input
            type="range"
            min="0.14"
            max="0.58"
            step="0.02"
            :disabled="!resolved3DConfig.groundSectorsVisible"
            :value="resolved3DConfig.groundSectorsOpacity"
            @input="patch3DConfig({ groundSectorsOpacity: Number($event.target.value) })"
          />
          <strong>{{ Math.round(resolved3DConfig.groundSectorsOpacity * 100) }}%</strong>
        </label>

        <label class="design3d-slider">
          <span>饼盘尺寸</span>
          <input
            type="range"
            min="0.6"
            max="1.4"
            step="0.05"
            :disabled="!resolved3DConfig.groundSectorsVisible"
            :value="resolved3DConfig.groundSectorsScale"
            @input="patch3DConfig({ groundSectorsScale: Number($event.target.value) })"
          />
          <strong>{{ Number(resolved3DConfig.groundSectorsScale).toFixed(2) }}×</strong>
        </label>
      </section>

      <!-- 3. 建模文件图层管理（08_魏都区3D城市建模） -->
      <section class="design3d-card">
        <div class="design3d-head">
          <h3 class="section-title">建模文件图层</h3>
          <span class="design3d-meta-tag">08_魏都3D建模</span>
        </div>

        <div class="design3d-layer-grid">
          <button
            v-for="item in CITY3D_MODEL_LAYER_ITEMS"
            :key="item.key"
            type="button"
            class="design3d-layer-tile"
            :class="{ 'is-on': resolved3DConfig.modelLayers[item.key] }"
            :aria-pressed="resolved3DConfig.modelLayers[item.key]"
            @click="toggleModelLayer(item.key)"
          >
            <span class="layer-tile-dot" aria-hidden="true" />
            <span class="layer-tile-text">
              <strong>{{ item.label }}</strong>
              <small>{{ item.meta }}</small>
            </span>
          </button>
        </div>
      </section>

      <!-- 4. 三维视角与日照光照 -->
      <section class="design3d-card">
        <div class="design3d-head">
          <h3 class="section-title">视角与日照</h3>
          <div class="design3d-preset-row">
            <button type="button" class="design3d-mini-btn" @click="emit('apply-3d-preset', 'overview')">俯瞰</button>
            <button type="button" class="design3d-mini-btn" @click="emit('apply-3d-preset', 'street')">近景</button>
            <button type="button" class="design3d-mini-btn" @click="emit('apply-3d-preset', 'north')">正北</button>
          </div>
        </div>

        <label class="design3d-slider">
          <span>俯仰角</span>
          <input
            type="range"
            min="20"
            max="72"
            step="1"
            :value="Math.round(props.pitch3d)"
            @input="emit('update-3d-pitch', Number($event.target.value))"
          />
          <strong>{{ Math.round(props.pitch3d) }}°</strong>
        </label>

        <label class="design3d-slider">
          <span>日照角度</span>
          <input
            type="range"
            min="0"
            max="360"
            step="5"
            :value="Math.round(resolved3DConfig.sunAzimuth)"
            @input="patch3DConfig({ sunAzimuth: Number($event.target.value) })"
          />
          <strong>{{ Math.round(resolved3DConfig.sunAzimuth) }}°</strong>
        </label>
      </section>

      <div class="design3d-footer">
        <button type="button" class="design3d-reset-btn" @click="emit('reset-3d-config')">
          恢复默认 3D 设置
        </button>
      </div>
    </div>

    <!-- Tab B：原有格内信息详情 -->
    <div v-else-if="!props.selectedGrid" class="drawer-scroll drawer-empty-state">
      <p>点击地图上的六边形或需求柱，即可查看该网格的详细需求与功能构成。</p>
    </div>

    <div v-else class="drawer-scroll scheme-c-scroll" :class="{ 'is-curtain-focus': props.demandCurtainOpen }">
      <!-- 1. 主操作双按钮（去重后仅保留此处，直接带参跳选址） -->
      <div
        v-if="Number.isFinite(props.selectedGrid.centerLng) && Number.isFinite(props.selectedGrid.centerLat)"
        class="grid-analysis-links"
        role="group"
        aria-label="沿用此需求网格的位置"
      >
        <button type="button" class="link-btn-secondary" @click="emit('open-grid-analysis', 'monitoring')">
          查看本格服务
        </button>
        <button
          type="button"
          class="link-btn-primary"
          @click="emit('open-grid-analysis', {
            tab: 'sites',
            focusGridId: props.selectedGrid?.gridId || '',
            recommendedChannel: demandServiceBalance.recommendedStationType || '',
            dayType: props.dayType,
            timePeriod: props.timePeriod,
          })"
        >
          以此格选址
        </button>
      </div>

      <!-- 2. 方案 C 核心双数字对比卡（Hover/Click 保留完整 6h 需求与 DC/AC 供给明细浮层） -->
      <section class="kpi-compare-grid" aria-label="格内需求与供给核心对比">
        <div
          class="kpi-compare-card is-hoverable"
          data-tip="hero"
          tabindex="0"
          :aria-describedby="activeTip === 'hero' ? tipId : undefined"
          @mouseenter="showTip"
          @mouseleave="scheduleTipClose"
          @focus="showTip"
          @blur="scheduleTipClose"
          @click="toggleTip"
        >
          <span class="kpi-card-label" :title="demandCard.title">
            <span>{{ demandCard.label }}</span>
            <span class="tip-cue" aria-hidden="true">i</span>
          </span>
          <strong class="kpi-card-num">
            {{ demandCard.value }}
            <small v-if="demandCard.unit">{{ demandCard.unit }}</small>
          </strong>
          <span class="kpi-card-sub" :class="`is-${demandCard.tone}`">
            {{ demandCard.sub }}
          </span>
        </div>

        <div
          class="kpi-compare-card is-hoverable"
          data-tip="balance"
          tabindex="0"
          :aria-describedby="activeTip === 'balance' ? tipId : undefined"
          @mouseenter="showTip"
          @mouseleave="scheduleTipClose"
          @focus="showTip"
          @blur="scheduleTipClose"
          @click="toggleTip"
        >
          <span class="kpi-card-label" :title="supplyCard.title">
            <span>{{ supplyCard.label }}</span>
            <span class="tip-cue" aria-hidden="true">i</span>
          </span>
          <strong class="kpi-card-num is-supply" :class="{ 'is-missing': supplyCard.isMissing }">
            {{ supplyCard.value }}
            <small v-if="supplyCard.unit">{{ supplyCard.unit }}</small>
          </strong>
          <span class="kpi-card-sub">{{ supplyCard.sub }}</span>
        </div>
      </section>

      <!-- 3. 方案 C 三格核心摘要（保障率/负荷率 · 缺口辆 · 可达站/格内站） -->
      <section class="summary-trio" aria-label="保障率与缺口摘要">
        <div
          class="summary-trio-cell is-tip-target"
          tabindex="0"
          :aria-describedby="trioTipText ? 'demand-trio-tip' : undefined"
          @mouseenter="showTrioTip('sat', $event)"
          @mouseleave="hideTrioTip"
          @focus="showTrioTip('sat', $event)"
          @blur="hideTrioTip"
        >
          <strong>{{ summaryTrio.satVal }}</strong>
          <span class="summary-trio-label is-sat">
            <svg class="trio-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 1.8 13 3.8v4.1c0 3.1-2.1 5.3-5 6.3-2.9-1-5-3.2-5-6.3V3.8L8 1.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
              <path d="m5.6 8 1.6 1.6 3.3-3.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>{{ summaryTrio.satLabel }}</span>
          </span>
        </div>
        <div
          class="summary-trio-cell is-tip-target"
          tabindex="0"
          :aria-describedby="trioTipText ? 'demand-trio-tip' : undefined"
          @mouseenter="showTrioTip('gap', $event)"
          @mouseleave="hideTrioTip"
          @focus="showTrioTip('gap', $event)"
          @blur="hideTrioTip"
        >
          <strong :class="{ 'is-warn': summaryTrio.gapWarn }">{{ summaryTrio.gapVal }}</strong>
          <span class="summary-trio-label" :class="{ 'is-warn': summaryTrio.gapWarn }">
            <svg class="trio-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 2.4 14 13H2L8 2.4Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
              <path d="M8 6.3v3.1M8 11.2v.1" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
            </svg>
            <span>缺口辆</span>
          </span>
        </div>
        <div
          class="summary-trio-cell is-tip-target"
          tabindex="0"
          :aria-describedby="trioTipText ? 'demand-trio-tip' : undefined"
          @mouseenter="showTrioTip('reach', $event)"
          @mouseleave="hideTrioTip"
          @focus="showTrioTip('reach', $event)"
          @blur="hideTrioTip"
        >
          <strong>{{ summaryTrio.reachVal }}</strong>
          <span class="summary-trio-label is-reach">
            <svg class="trio-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M9.1 2.2 4.2 9h3.5l-.8 4.8L11.8 7H8.3l.8-4.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
            </svg>
            <span>{{ summaryTrio.reachLabel }}</span>
          </span>
        </div>
      </section>

      <Teleport to="body">
        <div
          v-if="trioTipText"
          id="demand-trio-tip"
          class="demand-trio-floating-tip"
          :style="trioTipStyle"
          role="tooltip"
        >
          {{ trioTipText }}
        </div>
      </Teleport>

      <!-- 4. 安静口径脚注与结构短板标签（已按 Sun 要求移除冗余建议块） -->
      <div class="advice-meta-row" aria-label="供需口径说明">
        <span class="advice-scope-text" :title="demandServiceBalance.scopeLabel || '10 分钟双通道 E2SFCA'">
          {{ isAllPeriodLocked ? `${allPeriodShortText} · 10 分钟供需匹配` : (demandServiceBalance.scope === 'e2sfca_10min' ? '10 分钟供需匹配' : '单格本地能力快照') }}
        </span>
        <span
          v-if="demandServiceBalance.shortfallTag || (demandServiceBalance.status === 'balanced' && demandServiceBalance.structuralGapLabel)"
          class="balance-sub-tag"
          :title="`结构短板：${demandServiceBalance.shortfallTag || demandServiceBalance.structuralGapLabel}`"
        >
          {{ demandServiceBalance.shortfallTag || demandServiceBalance.structuralGapLabel }}
        </span>
      </div>

      <!-- 5. 方案 C 简洁分隔行列表（变电约束常显，相对全区与格内充电站默认展开） -->
      <div class="divider-list">
        <!-- 5.1 变电约束 -->
        <div class="divider-static-row">
          <span class="divider-row-label">变电约束</span>
          <span class="divider-row-val" :title="substationRowText">{{ substationRowText }}</span>
        </div>

        <!-- 5.2 五类功能构成（开启 2D 泰森卷帘时隐藏并清空 POI 高亮） -->
        <div
          v-if="categoryBreakdown.length > 0 && !props.demandCurtainOpen"
          class="divider-fold-item"
          :class="{ 'has-grid-pois': activePoiCategoryId }"
        >
          <button
            type="button"
            class="divider-fold-btn"
            data-fold="mix"
            :aria-expanded="openRows.mix"
            @click="toggleRow('mix')"
          >
            <span class="divider-row-label">
              五类功能构成
              <small v-if="previewCategory" class="divider-row-hint">
                （{{ previewCategory.label }} {{ previewCategory.poiCount }}）
              </small>
              <small v-else-if="totalPoiInBreakdown != null" class="divider-row-hint">
                （{{ totalPoiInBreakdown }} 处）
              </small>
            </span>
            <span class="divider-row-action">{{ openRows.mix ? '收起' : '查看' }}</span>
          </button>

          <div v-if="openRows.mix" class="divider-fold-body">
            <div
              v-if="activeCategorySegments.length > 0"
              class="mix-stack-bar"
              role="group"
              aria-label="按功能占比切换格内 POI"
            >
              <button
                v-for="seg in activeCategorySegments"
                :key="seg.id"
                type="button"
                class="mix-stack-seg"
                :class="{ 'is-hovered': hoveredCatId === seg.id }"
                :style="{ flexGrow: seg.poiCount, backgroundColor: seg.color }"
                :disabled="!canSelectGridPoi"
                :aria-pressed="activePoiCategoryId === seg.id"
                :aria-label="`${seg.label}：${seg.poiCount} 处 POI`"
                :title="`${seg.label}：${seg.poiCount} 处（${formatMetric(seg.poiSharePct, '%')}）`"
                @click="toggleGridPoiCategory(seg)"
                @mouseenter="hoveredCatId = seg.id"
                @mouseleave="hoveredCatId = ''"
              ></button>
            </div>
            <div v-else class="mix-stack-empty" aria-hidden="true"></div>

            <div class="mix-chip-grid" role="group" aria-label="按功能类别切换格内 POI">
              <button
                v-for="cat in categoryBreakdown"
                :key="cat.id"
                type="button"
                class="mix-chip"
                :class="{ 'is-hovered': hoveredCatId === cat.id }"
                :style="{ '--poi-color': cat.color }"
                :disabled="cat.poiCount === 0 || cat.poiCount == null || !canSelectGridPoi"
                :aria-pressed="activePoiCategoryId === cat.id"
                @click="toggleGridPoiCategory(cat)"
                @mouseenter="hoveredCatId = cat.poiCount > 0 ? cat.id : ''"
                @mouseleave="hoveredCatId = ''"
              >
                <span class="mix-chip-swatch"></span>
                <span class="mix-chip-name">{{ cat.label }}</span>
                <strong class="mix-chip-val">{{ cat.poiCount ?? '—' }}</strong>
                <span v-if="cat.poiCount > 0 && cat.poiSharePct != null" class="mix-chip-pct">{{ Math.round(cat.poiSharePct) }}%</span>
              </button>
            </div>

            <ul v-if="demandDecompositionRows.length" class="diag-why-list" aria-label="五类功能需求贡献拆解">
              <li v-for="row in demandDecompositionRows" :key="row.id" class="diag-why-row">
                <span class="diag-why-name">
                  <i :style="{ backgroundColor: row.color }"></i>
                  <span>{{ row.label }}需求</span>
                </span>
                <strong>{{ row.vehicles.toFixed(1) }} 辆 ({{ row.sharePercent.toFixed(0) }}%)</strong>
              </li>
            </ul>
          </div>
        </div>

        <!-- 5.3 相对全区（默认展开，支持收起与 2×2 符号化指标对照） -->
        <div class="divider-fold-item">
          <button
            type="button"
            class="divider-fold-btn"
            data-fold="relative"
            :aria-expanded="openRows.relative"
            @click="toggleRow('relative')"
          >
            <span class="divider-row-label">
              相对全区<small class="divider-row-hint">（{{ relativeRowSummary }}）</small>
            </span>
            <span class="divider-row-action">{{ openRows.relative ? '收起' : '查看' }}</span>
          </button>

          <div v-if="openRows.relative" class="divider-fold-body">
            <button
              type="button" class="scale-legend" data-tip="legend"
              :aria-describedby="activeTip === 'legend' ? tipId : undefined"
              :aria-pressed="pinned && activeTip === 'legend'"
              @mouseenter="showTip" @mouseleave="scheduleTipClose"
              @focus="showTip" @blur="scheduleTipClose" @click="toggleTip"
            >
              <strong>相对全区</strong>
              <span>低</span>
              <span class="energy-bars" aria-hidden="true">
                <i v-for="n in 4" :key="n" :class="`s${n} lv-${n}`"></i>
              </span>
              <span>高</span> · <i class="legend-dash" aria-hidden="true"></i> 无站
            </button>
            <div class="grid-metrics">
              <template v-for="(metric, key) in relativeMetrics" :key="key">
                <button
                  type="button" class="metric-item" :data-tip="key"
                  :aria-label="`${metricNames[key]}，${metric.label}，点击固定明细`"
                  :aria-describedby="activeTip === key ? tipId : undefined"
                  :aria-pressed="pinned && activeTip === key"
                  @mouseenter="showTip" @mouseleave="scheduleTipClose"
                  @focus="showTip" @blur="scheduleTipClose" @click="toggleTip"
                >
                  <span class="metric-sym" aria-hidden="true">
                    <svg v-if="key === 'owners'" viewBox="0 0 16 16" fill="none">
                      <circle cx="8" cy="5.5" r="2.6" stroke="currentColor" stroke-width="1.3" />
                      <path d="M3 13a5 5 0 0 1 10 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
                    </svg>
                    <svg v-else viewBox="0 0 16 16" fill="none">
                      <path d="M2.6 11a5.8 5.8 0 1 1 10.8 0M8 10.6 10.8 7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
                    </svg>
                  </span>
                  <span class="metric-content">
                    <span>{{ metricNames[key] }}</span>
                    <span v-if="metric.level" class="metric-val-row">
                      <span class="energy-bars" :class="`lv-${metric.level}`" aria-hidden="true">
                        <i v-for="n in 4" :key="n" :class="[`s${n}`, { 'is-on': n <= metric.level }]"></i>
                        <i class="tier-dot"></i>
                      </span>
                      <strong class="metric-direct-num">
                        {{ key === 'owners' ? formatMetric(metric.value, '辆') : formatMetric(metric.value, '辆/站') }}
                      </strong>
                    </span>
                    <span v-else-if="metric.status === 'zero_station'" class="zero-station-symbol">无站空白</span>
                    <strong v-else>—</strong>
                  </span>
                </button>
                <div class="metric-item">
                  <span class="metric-sym" aria-hidden="true">
                    <svg v-if="key === 'owners'" viewBox="0 0 16 16" fill="none">
                      <path d="M9.1 2.2 4.2 9h3.5l-.8 4.8L11.8 7H8.3l.8-4.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                    </svg>
                    <svg v-else viewBox="0 0 16 16" fill="none">
                      <path d="M8 2a4.3 4.3 0 0 0-4.3 4.3c0 3 4.3 7.5 4.3 7.5s4.3-4.5 4.3-7.5A4.3 4.3 0 0 0 8 2Z" stroke="currentColor" stroke-width="1.3" />
                      <circle cx="8" cy="6.3" r="1.4" stroke="currentColor" stroke-width="1.2" />
                    </svg>
                  </span>
                  <div v-if="key === 'owners'" class="metric-content">
                    <span>格内充电站</span>
                    <strong>{{ stationCount != null ? `${stationCount} 处` : '—' }}</strong>
                  </div>
                  <div v-else class="metric-content">
                    <span>活跃 POI</span>
                    <strong>{{ props.gridDetail?.poiCount != null ? `${props.gridDetail.poiCount} 处` : '—' }}</strong>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </div>

        <!-- 5.4 格内充电站清单（默认展开，支持收起与悬停联动定位） -->
        <div class="divider-fold-item">
          <button
            type="button"
            class="divider-fold-btn"
            data-fold="stations"
            :aria-expanded="openRows.stations"
            @click="toggleRow('stations')"
          >
            <span class="divider-row-label">格内充电站</span>
            <span class="divider-row-action">
              {{ stationsReady ? `${stationList.length} 站` : '加载中' }} {{ openRows.stations ? '收起' : '›' }}
            </span>
          </button>

          <div v-if="openRows.stations" class="divider-fold-body">
            <div v-if="!stationsReady" class="empty-note">
              正在读取格内充电站登记信息…
            </div>
            <div v-else-if="stationList.length === 0" class="empty-note">
              当前六边形内暂无已登记充电站（{{ demandServiceBalance.reachableStationCount > 0 ? `10 分钟可达周边 ${demandServiceBalance.reachableStationCount} 站` : '需求供给空白格' }}）。
            </div>
            <ul v-else class="station-list" role="list">
              <li
                v-for="st in stationList"
                :key="st.id || st.name"
                class="station-row"
                @mouseenter="emit('hover-station', st)"
                @mouseleave="clearStationHover"
                @focusin="emit('hover-station', st)"
                @focusout="clearStationHover"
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
                  :aria-label="`定位${st.name || '该充电站'}`"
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
          </div>
        </div>
      </div>

      <!-- 公共明细浮层（挂到 body，支持顶部双数字卡与相对全区所有触发器） -->
      <Teleport to="body">
        <div
          v-if="activeTip" :id="tipId" ref="tipRef" class="metric-tip" role="tooltip"
          @mouseenter="keepTipOpen" @mouseleave="scheduleTipClose"
        >
          <template v-if="tipMetric">
            <div class="tip-head">
              <strong>{{ metricNames[activeTip] }} · 相对全区</strong>
              <b :class="`lv-${tipMetric.level ?? tipMetric.status}`">{{ tipMetric.label }}</b>
            </div>
            <template v-if="activeTip === 'owners'">
              <div>本格估算车主<strong>{{ formatMetric(tipMetric.value, ' 辆') }}</strong></div>
              <div>全区网格均值<strong>{{ formatMetric(tipMetric.districtMeanOwners, ' 辆') }}</strong></div>
              <div>占全区比重<strong>{{ formatMetric(tipMetric.sharePct, '%', 2) }}</strong></div>
              <div v-if="tipMetric.rank">车主规模排名<strong>第 {{ tipMetric.rank }} / {{ tipMetric.validGridCount }} 格</strong></div>
            </template>
            <template v-else>
              <div>本格站均压力<strong>{{ formatMetric(tipMetric.value, ' 辆/站') }}</strong></div>
              <div>全区有站格均值<strong>{{ formatMetric(tipMetric.districtMeanPressure, ' 辆/站') }}</strong></div>
              <p v-if="tipMetric.status === 'zero_station'">
                本格估算车主 {{ formatMetric(relativeMetrics.owners.value, ' 辆') }}，无登记站点，不按零压力计算。
              </p>
              <p v-else-if="tipMetric.value != null">格内 {{ stationCount }} 座充电站共同承接，基准取全区 {{ tipMetric.stationedGridCount }} 个有站有效格。</p>
            </template>
            <div v-if="tipMetric.ratio != null">相对均值<strong>{{ formatMetric(tipMetric.ratio, '×', 2) }}</strong></div>
          </template>
          <template v-else-if="activeTip === 'hero'">
            <div class="tip-head">
              <strong>{{ isAllPeriodLocked ? '全时段加权需求明细（6h）' : '时段充电需求明细（6h）' }}</strong>
              <b>{{ isAllPeriodLocked ? allPeriodShortText : `${shortDayPeriodLabel} · ${rankText}` }}</b>
            </div>
            <div>小时均值<strong>{{ formatMetric(demandServiceBalance.hourlyMeanVehicles, ' 辆/时') }}</strong></div>
            <div v-if="demandServiceBalance.dc.demandVehicles != null">
              直流快充 DC 需求<strong>~{{ demandServiceBalance.dc.demandVehicles.toFixed(1) }} 辆</strong>
            </div>
            <div v-if="demandServiceBalance.ac.demandVehicles != null">
              交流慢充 AC 需求<strong>~{{ demandServiceBalance.ac.demandVehicles.toFixed(1) }} 辆</strong>
            </div>
            <template v-if="isAllPeriodLocked">
              <div v-if="demandServiceBalance.worstScenario">
                最差保障情景<strong>{{ formatScenarioKeyLabel(demandServiceBalance.worstScenario) }}<template v-if="demandServiceBalance.worstSatisfaction != null"> · {{ Math.round(demandServiceBalance.worstSatisfaction * 100) }}%</template></strong>
              </div>
              <div v-if="demandServiceBalance.gapScenarioCount != null">
                存在缺口情景数<strong>{{ demandServiceBalance.gapScenarioCount }} / {{ activeAllPeriodMeta?.totalScenarioCount ?? 8 }}</strong>
              </div>
              <p>按路径 B 逐情景运行 E2SFCA 后按权重聚合；缺数情景从分母剔除，绝不按 0 填补。</p>
            </template>
            <p v-else>等于底栏 24h 曲线该时段 6 小时之和；热力分按全区八情景峰值归一化为 0–100。</p>
          </template>
          <template v-else-if="activeTip === 'balance'">
            <template v-if="isAllPeriodLocked">
              <div class="tip-head">
                <strong>全时段供需匹配明细（10 分钟）</strong>
                <b>{{ demandServiceBalance.tagLabel }}</b>
              </div>
              <div>
                加权承接 / 缺口
                <strong>
                  {{ demandServiceBalance.servedVehicles != null ? `${demandServiceBalance.servedVehicles.toFixed(1)} 辆` : '—' }}
                  / {{ demandServiceBalance.gapVehicles != null ? `${demandServiceBalance.gapVehicles.toFixed(1)} 辆` : '—' }}
                </strong>
              </div>
              <div>
                直流快充 DC
                <strong>
                  保障 {{ demandServiceBalance.satDc != null ? `${Math.round(demandServiceBalance.satDc * 100)}%` : '—' }}
                  · 缺 {{ demandServiceBalance.gapDc != null ? `${demandServiceBalance.gapDc.toFixed(1)} 辆` : '—' }}
                </strong>
              </div>
              <div>
                交流慢充 AC
                <strong>
                  保障 {{ demandServiceBalance.satAc != null ? `${Math.round(demandServiceBalance.satAc * 100)}%` : '—' }}
                  · 缺 {{ demandServiceBalance.gapAc != null ? `${demandServiceBalance.gapAc.toFixed(1)} 辆` : '—' }}
                </strong>
              </div>
              <p>{{ demandServiceBalance.scopeLabel }}</p>
            </template>
            <template v-else>
              <div class="tip-head">
                <strong>本地供需能力明细（6h）</strong>
                <b>
                  {{ shortDayPeriodLabel }} · {{ demandServiceBalance.tagLabel }}<template v-if="demandServiceBalance.status === 'balanced' && demandServiceBalance.structuralGapLabel"> · {{ demandServiceBalance.structuralGapLabel }}</template>
                </b>
              </div>
              <div v-if="demandServiceBalance.capacityLoadPct != null">
                本地总负荷率（≥85% 判偏紧）
                <strong>{{ demandServiceBalance.capacityLoadPct }}%</strong>
              </div>
              <div>
                直流快充 DC
                <strong>
                  需 {{ demandServiceBalance.dc.demandVehicles != null ? demandServiceBalance.dc.demandVehicles.toFixed(1) : '—' }}
                  / 能 {{ demandServiceBalance.dc.capacityVehicles != null ? `${demandServiceBalance.dc.capacityVehicles.toFixed(1)} 辆` : (demandServiceBalance.dc.guns != null ? `${formatGunCount(demandServiceBalance.dc.guns)} 枪` : '—') }}
                </strong>
              </div>
              <div v-if="demandServiceBalance.dc.guns != null">
                快充配置（{{ demandServiceBalance.dc.label }}）
                <strong>{{ formatGunCount(demandServiceBalance.dc.guns) }} 枪<template v-if="demandServiceBalance.dc.powerKw"> · {{ demandServiceBalance.dc.powerKw }} kW</template></strong>
              </div>
              <div>
                交流慢充 AC
                <strong>
                  需 {{ demandServiceBalance.ac.demandVehicles != null ? demandServiceBalance.ac.demandVehicles.toFixed(1) : '—' }}
                  / 能 {{ demandServiceBalance.ac.capacityVehicles != null ? `${demandServiceBalance.ac.capacityVehicles.toFixed(1)} 辆` : (demandServiceBalance.ac.guns != null ? `${formatGunCount(demandServiceBalance.ac.guns)} 枪` : '—') }}
                </strong>
              </div>
              <div v-if="demandServiceBalance.ac.guns != null">
                慢充配置（{{ demandServiceBalance.ac.label }}）
                <strong>{{ formatGunCount(demandServiceBalance.ac.guns) }} 枪<template v-if="demandServiceBalance.ac.powerKw"> · {{ demandServiceBalance.ac.powerKw }} kW</template></strong>
              </div>
              <div v-if="demandServiceBalance.guns != null">
                格内有效枪数 / 装机
                <strong>{{ formatGunCount(demandServiceBalance.guns) }} 枪<template v-if="demandServiceBalance.installedPowerKw != null"> · {{ demandServiceBalance.installedPowerKw }} kW</template></strong>
              </div>
              <p>{{ demandServiceBalance.scopeLabel }}</p>
            </template>
          </template>
          <template v-else>
            <strong>本格值 ÷ 全区均值</strong>
            <p>估算车主对比全区有效格，站均压力只对比有站有效格。虚线表示无站，横线表示暂无可比数据。</p>
          </template>
          <footer v-if="tipMetric || activeTip === 'legend'">
            <span v-for="(range, i) in scaleRanges" :key="range" :class="`lv-${i + 1}`">
              <b>{{ i + 1 }}格</b> {{ range }}
            </span>
          </footer>
        </div>
      </Teleport>
    </div>
  </aside>
</template>

<style scoped>
.grid-analysis-links {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
}

.grid-analysis-links button {
  min-height: 30px;
  padding: 5px 8px;
  border-radius: 8px;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
}

.link-btn-secondary {
  color: var(--text-primary, #1e293b);
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.12));
  background: var(--felt-card, rgba(255, 255, 255, 0.65));
}

.link-btn-secondary:hover {
  background: color-mix(in srgb, var(--text-primary, #0f172a) 6%, transparent);
}

.link-btn-primary {
  color: #ffffff;
  border: 1px solid var(--accent, #2563eb);
  background: var(--accent, #2563eb);
}

.link-btn-primary:hover {
  opacity: 0.92;
}

.scheme-c-scroll.is-curtain-focus {
  box-shadow: inset 0 0 0 1.5px rgba(37, 99, 235, 0.22);
}

.drawer-head-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.dom-text {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #64748b);
}

.metric-val-row {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.metric-direct-num {
  font-size: 11px;
  font-weight: 700;
  color: var(--text-primary, #0f172a);
  white-space: nowrap;
}

.grid-drawer {
  position: absolute;
  top: var(--nav-float-offset, 60px);
  right: 16px;
  height: auto;
  max-height: calc(100% - 226px);
  width: 336px;
  z-index: 21;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  overflow: hidden;
}

.grid-drawer.is-resizing {
  user-select: none;
  border-color: rgba(37, 99, 235, 0.35);
}

/* 3D 模式下底部预留给右下角 2D 参考小地图（142px）与工具栏（58px），确保三层右对齐零重叠 */
.grid-drawer.is-3d-mode {
  max-height: calc(100% - 274px);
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
  border-bottom: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  background: transparent;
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
  padding: 0 7.5px;
  border-radius: 6px;
  background: rgba(24, 24, 27, 0.06);
  border: 1px solid rgba(24, 24, 27, 0.08);
  color: var(--text-primary, #18181b);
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
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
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
  background: rgba(15, 23, 42, 0.06);
  color: #111827;
}

.drawer-scroll {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 11px 14px 13px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.is-hoverable {
  cursor: help;
}

.kpi-compare-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.kpi-compare-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-card, rgba(255, 255, 255, 0.56));
  font-variant-numeric: tabular-nums;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.kpi-compare-card.is-hoverable:hover,
.kpi-compare-card.is-hoverable:focus-visible {
  border-color: color-mix(in srgb, var(--accent, #2563eb) 45%, transparent);
  outline: none;
}

.kpi-card-label {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
}

.tip-cue {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 13px;
  height: 13px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--text-muted, #71717a) 45%, transparent);
  font-size: 9px;
  font-weight: 700;
  font-style: normal;
  line-height: 1;
  color: var(--text-muted, #71717a);
  flex-shrink: 0;
}

.kpi-card-num {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.15;
  color: var(--text-primary, #0f172a);
}

.kpi-card-num.is-supply {
  color: var(--accent, #2563eb);
}

.kpi-card-num.is-missing {
  font-size: 16px;
  color: var(--tier-amber, #d97706);
}

.kpi-card-num small {
  margin-left: 2px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #64748b);
}

.kpi-card-sub {
  font-size: 10px;
  color: var(--text-muted, #64748b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kpi-card-sub.is-above {
  color: var(--accent, #2563eb);
}

.summary-trio {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  font-variant-numeric: tabular-nums;
}

.summary-trio-cell {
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

.summary-trio-cell strong {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary, #0f172a);
}

.summary-trio-cell strong.is-warn {
  color: #c2410c;
}

.summary-trio-label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10px;
  color: var(--text-muted, #64748b);
}

.trio-ico {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  opacity: 0.85;
}

.summary-trio-label.is-sat .trio-ico { color: var(--tier-green, #059669); }
.summary-trio-label.is-warn .trio-ico { color: #c2410c; }
.summary-trio-label.is-reach .trio-ico { color: var(--accent, #2563eb); }

.summary-trio-cell.is-tip-target { cursor: help; }
.summary-trio-cell.is-tip-target:hover { background: rgba(148, 163, 184, 0.14); }

:global(.demand-trio-floating-tip) {
  position: fixed;
  z-index: 95;
  width: 240px;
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

:global(:root[data-theme="dark"] .demand-trio-floating-tip) {
  background: rgba(24, 24, 28, 0.985);
  border-color: rgba(255, 255, 255, 0.14);
  color: #f1f5f9;
}

.advice-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 2px;
}

.advice-scope-text {
  font-size: 10px;
  color: var(--text-muted, #64748b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.balance-tag {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(100, 116, 139, 0.3);
  background: transparent;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  color: var(--text-secondary, #475569);
}
.balance-tag.is-red { border-color: color-mix(in srgb, var(--tier-red) 55%, transparent); color: var(--tier-red); }
.balance-tag.is-orange { border-color: rgba(234, 88, 12, 0.5); color: #c2410c; }
.balance-tag.is-amber { border-color: color-mix(in srgb, var(--tier-amber) 55%, transparent); color: #b45309; }
.balance-tag.is-green { border-color: color-mix(in srgb, var(--tier-green) 55%, transparent); color: var(--tier-green); }

.balance-sub-tag {
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  color: #b45309;
}

[data-theme="dark"] .balance-tag.is-orange,
[data-theme="dark"] .summary-trio-cell strong.is-warn,
[data-theme="dark"] .summary-trio-label.is-warn .trio-ico { color: #fb923c; }
[data-theme="dark"] .balance-tag.is-amber,
[data-theme="dark"] .balance-sub-tag { color: #fbbf24; }

.divider-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.08));
}

.divider-static-row,
.divider-fold-item {
  border-bottom: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.08));
}

.divider-static-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 2px;
  font-size: 11px;
}

.divider-fold-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 2px;
  border: none;
  background: transparent;
  font: inherit;
  font-size: 11px;
  text-align: left;
  cursor: pointer;
  color: var(--text-primary, #0f172a);
}

.divider-fold-btn:hover .divider-row-label {
  color: var(--text-primary, #0f172a);
}

.divider-row-label {
  color: var(--text-muted, #64748b);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.divider-row-hint {
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
  font-variant-numeric: tabular-nums;
}

.divider-row-val {
  color: var(--text-primary, #0f172a);
  font-weight: 500;
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.divider-row-action {
  color: var(--accent, #2563eb);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.divider-fold-body {
  padding: 2px 0 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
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
  color: var(--text-primary, #18181b);
}

.sec-sym {
  width: 12.5px;
  height: 12.5px;
  color: var(--text-muted, #71717a);
}

.section-meta {
  font-size: 10px;
  color: var(--text-muted, #71717a);
  font-variant-numeric: tabular-nums;
}

.grid-drawer,
.metric-tip {
  --tier-green: #059669;
  --tier-blue: #2563eb;
  --tier-amber: #d97706;
  --tier-red: #dc2626;
  --tier-track: color-mix(in srgb, var(--text-muted, #64748b) 25%, transparent);
}

[data-theme="dark"] .grid-drawer,
[data-theme="dark"] .metric-tip {
  --tier-green: #34d399;
  --tier-blue: #60a5fa;
  --tier-amber: #fbbf24;
  --tier-red: #f87171;
}

.lv-1 { --tier: var(--tier-green); }
.lv-2 { --tier: var(--tier-blue); }
.lv-3, .lv-zero_station { --tier: var(--tier-amber); }
.lv-4 { --tier: var(--tier-red); }

.scale-legend {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 22px;
  padding: 2px 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font: inherit;
  color: var(--text-secondary, #52525b);
  font-size: 10.5px;
  white-space: nowrap;
  cursor: help;
}

.scale-legend strong { margin-right: auto; }
.scale-legend:hover, .scale-legend:focus-within, .scale-legend[aria-pressed="true"] {
  background: var(--felt-card, #f8fafc);
}

.legend-dash {
  width: 12px;
  height: 8px;
  border: 1px dashed var(--tier-amber);
  border-radius: 2px;
}

.grid-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.metric-item {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px;
  font: inherit;
  text-align: left;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.08));
  border-radius: 10px;
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
}

button.metric-item { cursor: pointer; }
button.metric-item:hover,
button.metric-item[aria-pressed="true"] { border-color: var(--accent, #2563eb); }
button.metric-item:focus-visible,
.scale-legend:focus-visible {
  outline: 2px solid var(--accent, #2563eb);
  outline-offset: 1px;
}

.metric-sym {
  width: 15px;
  height: 15px;
  margin-top: 2px;
  flex-shrink: 0;
  color: var(--text-muted, #71717a);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.metric-sym svg {
  width: 14px;
  height: 14px;
}

.metric-content {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  font-size: 11px;
  line-height: 1.3;
  color: var(--text-secondary, #52525b);
}

.metric-content strong {
  font-size: 13px;
  color: var(--text-primary, #18181b);
  font-variant-numeric: tabular-nums;
}

.energy-bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 3px;
  height: 15px;
}

.energy-bars i {
  width: 5px;
  border-radius: 2px;
  background: var(--tier-track);
}

.energy-bars .s1 { height: 40%; }
.energy-bars .s2 { height: 60%; }
.energy-bars .s3 { height: 80%; }
.energy-bars .s4 { height: 100%; }
.energy-bars .is-on { background: var(--tier); }
.energy-bars .tier-dot {
  align-self: center;
  width: 6px;
  height: 6px;
  margin-left: 3px;
  border-radius: 50%;
  background: var(--tier);
}

.scale-legend .energy-bars { height: 10px; gap: 2px; }
.scale-legend .energy-bars i { background: var(--tier); width: 3.5px; }

.zero-station-symbol {
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px dashed var(--tier-amber);
  color: color-mix(in srgb, var(--tier-amber) 70%, var(--text-primary, #18181b));
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}

.metric-tip {
  position: fixed;
  z-index: 1000;
  box-sizing: border-box;
  width: min(304px, 100vw - 16px);
  max-height: calc(100vh - 16px);
  overflow: auto;
  padding: 11px 12px;
  border-radius: 10px;
  border: 1px solid var(--felt-border, #e2e8f0);
  background: var(--felt-surface, #fff);
  backdrop-filter: var(--felt-blur, blur(22px));
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
  font-size: 11.5px;
  line-height: 1.55;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary, #52525b);
}

.metric-tip > div {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  margin-top: 3px;
}

.metric-tip .tip-head { margin: 0 0 6px; font-size: 12px; }
.metric-tip strong { color: var(--text-primary, #18181b); }
.metric-tip b { color: color-mix(in srgb, var(--tier, currentColor) 70%, var(--text-primary, #18181b)); }
.metric-tip p { margin: 4px 0 0; }
.metric-tip footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 3px;
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--felt-border, #e2e8f0);
  font-size: 10px;
}
.metric-tip footer span { white-space: nowrap; }

.empty-note {
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
}

.station-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 226px;
  overflow-y: auto;
  scrollbar-width: thin;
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
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
}

.station-row:hover,
.station-row:focus-within {
  border-color: var(--accent, #2563eb);
  background: var(--accent-soft, rgba(37, 99, 235, 0.10));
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
  background: rgba(239, 246, 255, 0.85);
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

/* 五类功能构成：100% 胶囊分段占比条 + 交互式轻量标签矩阵 */
.mix-stack-bar {
  display: flex;
  align-items: stretch;
  gap: 3px;
  height: 16px;
  padding: 2px;
  border-radius: 999px;
  background: var(--felt-border-subtle, rgba(15, 23, 42, 0.055));
}

.mix-stack-seg {
  flex: 1 1 0;
  min-width: 7px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  cursor: pointer;
  transition: transform 0.16s ease, opacity 0.16s ease, filter 0.16s ease;
}

.mix-stack-seg.is-hovered,
.mix-stack-seg[aria-pressed="true"] {
  transform: scaleY(1.22);
  filter: saturate(1.12);
}

.has-grid-pois .mix-stack-seg[aria-pressed="false"]:not(.is-hovered) { opacity: 0.45; }
.has-grid-pois .mix-chip[aria-pressed="false"]:not(.is-hovered) { opacity: 0.7; }

.mix-stack-seg:focus-visible,
.mix-chip:focus-visible {
  outline: 2px solid var(--accent, #2563eb);
  outline-offset: 2px;
}

.mix-stack-empty {
  height: 8px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
}

.mix-chip-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.mix-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3.5px 8px;
  border-radius: 999px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.075));
  background: var(--felt-card, rgba(255, 255, 255, 0.56));
  font: inherit;
  font-size: 10.5px;
  line-height: 1.2;
  color: var(--text-secondary, #334155);
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, opacity 0.14s ease, transform 0.14s ease;
}

.mix-chip.is-hovered,
.mix-chip[aria-pressed="true"] {
  background: color-mix(in srgb, var(--poi-color) 14%, var(--felt-card, #fff));
  border-color: var(--poi-color);
}

.mix-chip[aria-pressed="true"] { box-shadow: inset 0 0 0 1px var(--poi-color); }
.mix-chip:disabled, .mix-stack-seg:disabled { cursor: not-allowed; }
.mix-chip:disabled { opacity: 0.52; }

@media (prefers-reduced-motion: reduce) {
  .mix-chip, .mix-stack-seg { transition: none; }
}

.mix-chip-swatch {
  background: var(--poi-color);
  width: 7px;
  height: 7px;
  border-radius: 2.5px;
  flex-shrink: 0;
}

.mix-chip-name { font-weight: 500; }

.mix-chip-val {
  font-weight: 700;
  color: var(--text-primary, #0f172a);
  font-variant-numeric: tabular-nums;
}

.mix-chip-pct {
  font-size: 9.8px;
  font-weight: 600;
  color: var(--text-muted, #64748b);
  font-variant-numeric: tabular-nums;
}

/* 3D 设计与格内信息共用侧边栏 Tab 与极简控件样式 */
.hex-chip.is-3d {
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
}

.drawer-tab-bar {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  margin: 0 14px 10px;
  padding: 3px;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.055);
}

.drawer-tab-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  padding: 0 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-size: 12px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}

.drawer-tab-btn:hover {
  color: #0f172a;
}

.drawer-tab-btn.is-active {
  background: #ffffff;
  color: #2563eb;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.09);
}

.tab-grid-tag {
  padding: 1px 5px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.1);
  color: #2563eb;
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.design3d-scroll {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.design3d-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: var(--felt-card, rgba(255, 255, 255, 0.64));
}

.design3d-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.design3d-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
}

.design3d-toggle input {
  accent-color: #2563eb;
}

.design3d-seg {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}

.design3d-seg.is-2col {
  grid-template-columns: repeat(2, 1fr);
}

.design3d-check-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: #475569;
  cursor: pointer;
}

.design3d-check-row input {
  accent-color: #2563eb;
}

.design3d-zone-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.design3d-zone-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.85);
  font-size: 11px;
  font-weight: 600;
  color: #334155;
  cursor: pointer;
  transition: background-color 140ms var(--ease-out), border-color 140ms var(--ease-out), color 140ms var(--ease-out), transform 140ms var(--ease-out);
}

.design3d-zone-pill:hover {
  border-color: rgba(37, 99, 235, 0.45);
  color: #0f172a;
}

.design3d-zone-pill.is-active {
  border-color: #2563eb;
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
  box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.2);
}

.design3d-zone-pill.is-dimmed {
  opacity: 0.46;
}

.design3d-clear-pill {
  height: 26px;
  padding: 0 8px;
  border: 1px dashed rgba(100, 116, 139, 0.45);
  border-radius: 999px;
  background: transparent;
  font-size: 10.5px;
  font-weight: 600;
  color: #64748b;
  cursor: pointer;
}

.design3d-clear-pill:hover {
  border-color: #2563eb;
  color: #2563eb;
}

.design3d-meta-tag {
  font-size: 10px;
  font-weight: 600;
  color: #64748b;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.05);
}

/* 3D 建模图层：去掉 8 块厚重蓝框卡片，改为清爽双列发丝线行 + 拨动开关指示 */
.design3d-layer-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 10px;
}

.design3d-layer-tile {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-direction: row-reverse;
  gap: 8px;
  padding: 7px 6px;
  border: none;
  border-bottom: 1px solid rgba(15, 23, 42, 0.06);
  border-radius: 6px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background-color 140ms var(--ease-out), transform 140ms var(--ease-out);
}

.design3d-layer-tile:hover {
  background: rgba(15, 23, 42, 0.04);
}

.design3d-layer-tile.is-on {
  background: transparent;
}

.layer-tile-dot {
  position: relative;
  width: 26px;
  height: 15px;
  border-radius: 999px;
  background: #cbd5e1;
  flex-shrink: 0;
  transition: background-color 160ms var(--ease-out);
}

.layer-tile-dot::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.22);
  transition: transform 160ms var(--ease-out);
}

.design3d-layer-tile.is-on .layer-tile-dot {
  background: var(--accent, #2563eb);
  box-shadow: none;
}

.design3d-layer-tile.is-on .layer-tile-dot::after {
  transform: translateX(11px);
}

/* 定制精致滑轨（替换粗糙原生浏览器 range 样式） */
.design3d-slider input[type="range"] {
  -webkit-appearance: none;
  appearance: none;
  height: 5px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.28);
  outline: none;
  cursor: pointer;
}

.design3d-slider input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #ffffff;
  border: 2px solid var(--accent, #2563eb);
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.22);
  cursor: pointer;
  transition: transform 140ms var(--ease-out);
}

.design3d-slider input[type="range"]::-webkit-slider-thumb:hover {
  transform: scale(1.1);
}

.layer-tile-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.layer-tile-text strong {
  font-size: 11px;
  font-weight: 600;
  color: #1e293b;
  line-height: 1.2;
}

.layer-tile-text small {
  font-size: 9.5px;
  color: #64748b;
  line-height: 1.2;
}

.design3d-layer-tile:not(.is-on) .layer-tile-text strong {
  color: #94a3b8;
}

.design3d-preset-row {
  display: inline-flex;
  gap: 4px;
}

.design3d-mini-btn {
  height: 22px;
  padding: 0 7px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.85);
  font-size: 10.5px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
}

.design3d-mini-btn:hover {
  border-color: #2563eb;
  color: #2563eb;
}

.design3d-seg-btn {
  height: 30px;
  padding: 0 6px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.85);
  font-size: 11.5px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
  transition: background-color 140ms var(--ease-out), border-color 140ms var(--ease-out), color 140ms var(--ease-out), transform 140ms var(--ease-out);
}

.design3d-seg-btn:hover:not(:disabled) {
  border-color: rgba(37, 99, 235, 0.4);
  color: #2563eb;
}

.design3d-seg-btn.is-active {
  border-color: #2563eb;
  background: #2563eb;
  color: #ffffff;
}

.design3d-seg-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.design3d-color-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(248, 250, 252, 0.9);
  border: 1px solid rgba(15, 23, 42, 0.06);
}

.design3d-swatches {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.design3d-swatch {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1.5px solid rgba(15, 23, 42, 0.18);
  border-radius: 50%;
  cursor: pointer;
}

.design3d-swatch.is-active {
  outline: 2px solid #2563eb;
  outline-offset: 1px;
}

.design3d-picker {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #475569;
  cursor: pointer;
}

.design3d-picker input {
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
}

.design3d-note {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: #64748b;
}

.design3d-slider {
  display: grid;
  grid-template-columns: 56px 1fr 34px;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: #334155;
}

.design3d-slider input[type='range'] {
  width: 100%;
  accent-color: #2563eb;
  cursor: pointer;
}

.design3d-slider strong {
  text-align: right;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: #0f172a;
}

.design3d-dot {
  width: 8px;
  height: 8px;
  border-radius: 3px;
  flex-shrink: 0;
}

.design3d-footer {
  display: flex;
  justify-content: flex-end;
}

.design3d-reset-btn {
  padding: 4px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 600;
  color: #64748b;
  cursor: pointer;
}

.design3d-reset-btn:hover {
  background: rgba(15, 23, 42, 0.05);
  color: #2563eb;
}

.drawer-empty-state {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 160px;
  text-align: center;
  font-size: 12px;
  line-height: 1.6;
  color: #64748b;
}

.diag-why-list {
  list-style: none;
  margin: 2px 0 0;
  padding: 6px 0 0;
  border-top: 1px dashed var(--felt-border-subtle, rgba(15, 23, 42, 0.08));
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.diag-why-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 10.5px;
  color: var(--text-secondary, #334155);
  font-variant-numeric: tabular-nums;
}

.diag-why-name {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.diag-why-name i {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  display: inline-block;
}

:global(:root[data-theme='dark']) .diag-why-row {
  color: #cbd5e1;
}

</style>
