<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  CHECKLIST_DIMENSIONS,
  CHECKLIST_STATUS_META,
  evaluateCandidateVerification,
  getNextChecklistStatus,
  SITE_CONTOUR_VIEW_MODES,
  SITE_LAND_PRICE_CAP_OPTIONS,
  SITE_SEARCH_RADIUS_OPTIONS,
  SITE_STATION_CLEARANCE_OPTIONS,
  STATION_POWER_OPTIONS,
  STATION_TIER_OPTIONS,
} from '../models/siteSelection.js'

// Atlas × Felt 风格「新增选址」右侧极简双页抽屉（336px，top: 72px; right: 58px;）：
// - Tab 1「地区情况」：聚焦当前选中区域实况（片区/地价/面积概览 + 整合式悬停显详情的空间核验条 + 450m 地上/地下可用载体 + 4 芯片踏勘核验）；
// - Tab 2「可建与参数」：集中设置充电站参数（站型等级/枪数/单枪功率）与空间筛选条件（缓冲半径/参考地价上限/既有站避让半径）。
// （24h 负荷与配电/投资图已优化迁至左侧面板微缩图下方；交通微循环与双碳卡片已按要求移除。）

const SHORT_CHECK_LABELS = {
  parking: '停车',
  land: '用地',
  roadAccess: '道路',
  power: '配电',
}

const CHECK_SHORT_TITLES = {
  boundary: '边界',
  remote_sensing_clear: '建筑水体',
  residential_zone: '居住区',
  buildable_contour: '空白轮廓',
  spacing: '既有站距',
  parking_ref: '停车载体',
}

const props = defineProps({
  impact: { type: Object, default: null },
  postImpact: { type: Object, default: null },
  checklistOverride: { type: Object, default: null },
  contourRegion: { type: Object, default: null },
  contourViewMode: { type: String, default: 'vector' },
  stationConfig: { type: Object, default: null },
  nearbyCarriers: { type: Object, default: null },
  bufferRadiusM: { type: Number, default: 1000 },
  bufferStationClearanceM: { type: Number, default: 200 },
  maxLandPricePerM2: { type: Number, default: null },
  isBest: { type: Boolean, default: false },
})

const emit = defineEmits([
  'close',
  'clear-contour-region',
  'change-contour-view-mode',
  'apply-only-plan',
  'remove-custom-candidate',
  'update-checklist',
  'select-station-tier',
  'change-station-config',
  'change-buffer-radius',
  'change-station-clearance',
  'change-max-land-price',
  'reset-spatial-filters',
  'open-3d-preview',
  'focus-location',
  'focus-nearest-substation',
])

const drawerTab = ref('area') // 'area' | 'params'
const hoveredCheckKey = ref('')
const customWidth = ref(null)
const isResizing = ref(false)
let activeResizeCleanup = null

function openTab(tabKey) {
  if (tabKey === 'area' || tabKey === 'params') {
    drawerTab.value = tabKey
  }
}

defineExpose({ openTab })

const drawerStyle = computed(() => (
  customWidth.value != null ? { width: `${customWidth.value}px` } : undefined
))

function startWidthResize(event) {
  if (event.button !== 0) return
  event.preventDefault()
  activeResizeCleanup?.()
  isResizing.value = true
  const startX = event.clientX
  const startW = customWidth.value ?? 336

  function onMove(moveEvent) {
    const nextW = Math.round(Math.max(308, Math.min(448, startW - (moveEvent.clientX - startX))))
    customWidth.value = nextW
  }

  function onStop() {
    isResizing.value = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onStop)
    window.removeEventListener('pointercancel', onStop)
    activeResizeCleanup = null
  }

  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onStop)
  window.addEventListener('pointercancel', onStop)
  activeResizeCleanup = onStop
}

function resetWidth() {
  customWidth.value = null
}

onBeforeUnmount(() => {
  activeResizeCleanup?.()
  activeResizeCleanup = null
})

const candidate = computed(() => props.impact?.candidate || null)
const cleanCandidateTitle = computed(() => {
  const raw = String(candidate.value?.shortName || candidate.value?.name || '').trim()
  return raw.replace(/^候选\s*[A-Za-z0-9]+\s*[·•\-]\s*/, '') || raw
})
const isCustom = computed(() => candidate.value?.sourceType === 'custom_map_pick')
const isBlocked = computed(() => candidate.value?.feasible === false)
const showingRegion = computed(() => Boolean(props.contourRegion))
const loadEcon = computed(() => props.postImpact?.loadEcon || null)

const substationSummary = computed(() => {
  const kva = loadEcon.value?.transformerKva || props.stationConfig?.transformerKva || 800
  const peakPct = typeof loadEcon.value?.peakTransformerLoadPct === 'number'
    ? loadEcon.value.peakTransformerLoadPct
    : null
  const gridId = candidate.value?.gridId || '魏都片区'
  let marginText = '裕度充足，可常规报装'
  let marginTone = 'is-emerald'
  if (peakPct !== null) {
    if (peakPct >= 85) {
      marginText = '高峰超 85% 警戒线，建议专线增容'
      marginTone = 'is-amber'
    } else if (peakPct >= 70) {
      marginText = '负荷适中，接近警戒需核查余量'
      marginTone = 'is-blue'
    }
  }
  return {
    kva,
    peakPctValue: peakPct ?? 0,
    peakPct: peakPct !== null ? `${peakPct}%` : '待测算',
    feedSource: `${gridId} 10kV`,
    marginText,
    marginTone,
  }
})

const costVisual = computed(() => {
  const equip = loadEcon.value?.equipmentCostWan ?? 0
  const land = loadEcon.value?.landCostWan ?? 0
  const total = loadEcon.value?.totalInvestWan ?? 0
  const equipPct = total > 0 ? Math.round((equip / total) * 100) : 75
  const landPct = Math.max(0, 100 - equipPct)
  const price = candidate.value?.estimatedLandPricePerM2
  // 魏都区常见参考地价区间 1200 ~ 3600 元/㎡ 映射标尺位置
  const priceMarkerPct = typeof price === 'number'
    ? Math.max(6, Math.min(94, Math.round(((price - 1200) / 2400) * 100)))
    : 45
  return {
    equip,
    land,
    total,
    equipPct,
    landPct,
    price,
    priceMarkerPct,
  }
})

// 整合空间核验条目（优先使用实时缓冲判别 checks；预设候选自动汇总关键空间事实，供 hover 查看完整说明）
const consolidatedChecks = computed(() => {
  const raw = candidate.value?.feasibilityChecks || []
  if (raw.length > 0) {
    return raw.map(ck => ({
      key: ck.key,
      shortLabel: CHECK_SHORT_TITLES[ck.key] || ck.label,
      label: ck.label,
      passed: ck.passed,
      isSoft: Boolean(ck.isSoft),
      detail: ck.detail,
    }))
  }
  const cand = candidate.value
  if (!cand) return []
  return [
    {
      key: 'boundary',
      shortLabel: '研究区内',
      label: '行政区划核验',
      passed: true,
      isSoft: false,
      detail: `位于许昌市魏都区 ${cand.zoneCode || '研究区'}（网格 ${cand.gridId || '—'}），在有效规划范围内。`,
    },
    {
      key: 'road',
      shortLabel: '道路接入',
      label: '道路开口可达',
      passed: true,
      isSoft: false,
      detail: cand.snappedRoadName
        ? `邻近普通道路「${cand.snappedRoadName}」，接入距离约 ${cand.snapDistM ?? 0} m（避开高速主线）。`
        : `距可接入普通道路约 ${cand.snapDistM ?? 0} m，具备进出站通道条件。`,
    },
    {
      key: 'spacing',
      shortLabel: '既有站距',
      label: '既有站防重避让',
      passed: true,
      isSoft: false,
      detail: cand.nearestExistingStation
        ? `距最近既有公开充电站「${cand.nearestExistingStation.name}」约 ${cand.nearestExistingStation.distM} m。`
        : '周边无紧邻既有公开充电站冲突。',
    },
  ]
})

const checkPassStats = computed(() => {
  const list = consolidatedChecks.value
  const passed = list.filter(c => c.passed).length
  const hasHardFail = list.some(c => !c.isSoft && !c.passed)
  return {
    total: list.length,
    passed,
    hasHardFail,
    summaryText: hasHardFail ? `${passed}/${list.length} 项通过` : `${passed}/${list.length} 全部通过`,
  }
})

const hoveredCheckItem = computed(() => (
  consolidatedChecks.value.find(c => c.key === hoveredCheckKey.value) || null
))

const verification = computed(() => (
  candidate.value
    ? evaluateCandidateVerification(candidate.value, props.checklistOverride)
    : null
))

function cycleDimension(dimKey) {
  if (!candidate.value || !verification.value) return
  const current = verification.value.checklist?.[dimKey] || 'pending'
  emit('update-checklist', {
    candidateId: candidate.value.id,
    dimensionKey: dimKey,
    nextStatus: getNextChecklistStatus(current),
  })
}

function formatLandUseLabel(raw) {
  if (!raw) return '综合用地'
  if (typeof raw === 'object') {
    return raw.label || raw.name || '综合用地'
  }
  const text = String(raw).trim()
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text)
      return parsed?.label || parsed?.name || '综合用地'
    } catch {
      return '综合用地'
    }
  }
  return text || '综合用地'
}

const regionLandUseLabel = computed(() => formatLandUseLabel(props.contourRegion?.landUseContext))
const candidateLandUseLabel = computed(() => formatLandUseLabel(candidate.value?.landUseContext))

const candidateNearestStation = computed(() => {
  const c = candidate.value
  if (!c) return { name: '', distM: null }
  const name = c.nearestExistingStation?.name || c.nearestStationName || ''
  const distM = c.nearestExistingStation?.distM ?? c.nearestStationDistM ?? null
  return { name, distM }
})

const activeStationConfig = computed(() => (
  props.stationConfig || props.postImpact?.stationConfig || candidate.value?.stationConfig || {
    tier: 'standard',
    tierLabel: '标准中型站',
    gunCount: 10,
    gunPowerKw: 120,
    totalPowerKw: 1200,
    transformerKva: 800,
    requiredAreaM2: 380,
  }
))

function stepGunCount(delta) {
  const current = Number(activeStationConfig.value?.gunCount) || 10
  const next = Math.max(2, Math.min(32, current + delta))
  if (next !== current) emit('change-station-config', { gunCount: next })
}

function selectGunPower(kw) {
  if (activeStationConfig.value?.gunPowerKw === kw) return
  emit('change-station-config', { gunPowerKw: kw })
}

function formatRadiusLabel(r) {
  return r >= 1000 ? `${(r / 1000).toFixed(r % 1000 === 0 ? 0 : 1)}km` : `${r}m`
}

const baselineSummaryText = computed(() => {
  const s = candidate.value?.remoteSensingStats
  if (s) {
    const resNote = s.excludeResidentialZones ? `、${s.excludedResidentialCount} 处居住区` : ''
    return `默认已剔除 ${s.excludedBuildingCount} 栋建筑、${s.excludedWaterCount} 处水体${resNote}与加油站 50m 红线`
  }
  return activeStationConfig.value.tier === 'micro'
    ? '默认已剔除建筑、水体与加油站；微型站允许社区边缘补盲'
    : '默认已剔除建筑、水体、加油站与居住区内部（标准/超充）'
})

watch(
  () => candidate.value?.id || '',
  () => {
    hoveredCheckKey.value = ''
  },
)

const regionCoordText = computed(() => {
  const c = props.contourRegion?.centerWgs84
  if (!Array.isArray(c) || c.length < 2) return '—'
  return `${Number(c[0]).toFixed(5)}°E, ${Number(c[1]).toFixed(5)}°N`
})
</script>

<template>
  <aside
    v-if="showingRegion || candidate"
    class="site-drawer"
    :class="{
      'is-resizing': isResizing,
      'is-region': showingRegion,
      'is-blocked': !showingRegion && isBlocked,
    }"
    :style="drawerStyle"
    :aria-label="showingRegion ? '可建设轮廓地块详情' : '选址地区情况与建站参数'"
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

    <!-- 分支 1：点击地图具体蓝色可建地块轮廓详情 -->
    <template v-if="showingRegion">
      <header class="drawer-head">
        <div class="drawer-identity">
          <div class="drawer-title-row">
            <span class="badge-chip is-emerald">{{ props.contourRegion.label }}</span>
            <span class="dom-badge">{{ props.contourRegion.gridId || '魏都全区' }}</span>
          </div>
          <p class="drawer-sub">
            {{ props.contourRegion.fitsStationArea ? '满足建设面积' : '面积偏紧' }}
            <template v-if="props.contourRegion.costPerformanceLabel"> · {{ props.contourRegion.costPerformanceLabel }}</template>
          </p>
        </div>
        <div class="drawer-head-actions">
          <button
            v-if="props.contourRegion?.centerWgs84"
            type="button"
            class="drawer-3d-btn"
            title="打开局部 1km 3D 实景踏勘与拟建站预览"
            @click="emit('open-3d-preview')"
          >
            3D 踏勘
          </button>
          <button type="button" class="drawer-close-btn" aria-label="关闭轮廓详情" @click="emit('close')">×</button>
        </div>
      </header>

      <div class="drawer-scroll">
        <div class="area-summary-strip">
          <div class="as-cell">
            <span>参考地价</span>
            <strong class="is-emerald">
              {{ props.contourRegion.estimatedLandPricePerM2 != null ? `¥${props.contourRegion.estimatedLandPricePerM2.toLocaleString()}/㎡` : '—' }}
            </strong>
          </div>
          <div class="as-cell">
            <span>轮廓面积</span>
            <strong class="is-blue">{{ props.contourRegion.areaWanM2 }} 万㎡</strong>
          </div>
          <div class="as-cell">
            <span>周边用地</span>
            <strong>{{ regionLandUseLabel }}</strong>
          </div>
        </div>

        <section class="compact-card">
          <div class="detail-list">
            <div class="detail-row">
              <span class="detail-k">位置 / 网格</span>
              <span class="detail-v">{{ props.contourRegion.zoneCode }} · {{ props.contourRegion.gridId || '—' }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-k">中心坐标</span>
              <span class="detail-v">{{ regionCoordText }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-k">接入道路</span>
              <span class="detail-v">
                {{ props.contourRegion.snappedRoadName || '普通道路' }}
                <template v-if="props.contourRegion.roadDistM != null">（约 {{ props.contourRegion.roadDistM }}m）</template>
              </span>
            </div>
            <div class="detail-row">
              <span class="detail-k">最近既有站</span>
              <span class="detail-v">
                {{ props.contourRegion.nearestStationName || '—' }}
                <template v-if="props.contourRegion.nearestStationDistM != null">（{{ props.contourRegion.nearestStationDistM }}m）</template>
              </span>
            </div>
            <div class="detail-row">
              <span class="detail-k">地块停车</span>
              <span class="detail-v">{{ props.contourRegion.nearbyParkingName || '无现成公共停车场' }}</span>
            </div>
          </div>
        </section>

        <div class="action-row">
          <button type="button" class="primary-cta" @click="emit('clear-contour-region')">返回当前选址地区</button>
        </div>
      </div>
    </template>

    <!-- 分支 2：候选场地 / 缓冲区 P1 双页抽屉 -->
    <template v-else>
      <header class="drawer-head">
        <div class="drawer-identity">
          <div class="drawer-title-row">
            <span class="badge-chip" :class="isBlocked ? 'is-red' : (isCustom ? 'is-emerald' : 'is-blue')">
              {{ candidate.code }}
            </span>
            <strong class="drawer-title" :title="candidate.name">
              {{ cleanCandidateTitle }}
            </strong>
          </div>
          <p class="drawer-sub">
            {{ isBlocked ? '暂不可建设' : (isCustom ? `缓冲可建 · ${candidate.searchRadiusM || props.bufferRadiusM}m` : (candidate.sourceType === 'amap_parking_poi' ? '公共停车场候选' : '可建候选场地')) }}
            <template v-if="props.isBest && !isBlocked"> · ★ 优选推荐</template>
          </p>
        </div>
        <div class="drawer-head-actions">
          <button
            type="button"
            class="drawer-3d-btn"
            title="打开局部 1km 3D 实景踏勘与拟建站模型"
            @click="emit('open-3d-preview')"
          >
            3D 踏勘
          </button>
          <button type="button" class="drawer-close-btn" aria-label="关闭候选详情抽屉" @click="emit('close')">×</button>
        </div>
      </header>

      <!-- 双页签：地区情况 | 可建与参数 -->
      <div class="drawer-tabs" role="tablist" aria-label="选址抽屉分页">
        <button
          type="button"
          role="tab"
          class="drawer-tab-btn"
          :class="{ 'is-active': drawerTab === 'area' }"
          :aria-selected="drawerTab === 'area'"
          @click="drawerTab = 'area'"
        >
          地区情况
        </button>
        <button
          type="button"
          role="tab"
          class="drawer-tab-btn"
          :class="{ 'is-active': drawerTab === 'params' }"
          :aria-selected="drawerTab === 'params'"
          @click="drawerTab = 'params'"
        >
          可建与参数
        </button>
      </div>

      <!-- Tab 1：2D 图形化展示地价成本与周围变电站/配电条件 -->
      <div v-if="drawerTab === 'area'" class="drawer-scroll">
        <!-- 1. 地价与建站成本（图化：投资双色堆叠条 + 地价区间标尺） -->
        <section class="compact-card visual-card" aria-label="地价与建站成本">
          <div class="card-head-row">
            <span class="card-title-with-ico">
              <span class="felt-ico-badge is-emerald" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none">
                  <path d="M2.5 13.5h11M4 13.5V5.2l4-2.4 4 2.4v8.3M6.5 8h3M6.5 10.5h3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="card-title">地价与建站成本</span>
            </span>
            <span class="meta-tag">{{ candidate.gridId || candidate.zoneCode || '魏都区' }}</span>
          </div>

          <div class="hero-metric-row">
            <div class="hm-primary">
              <span class="hm-label">静态总投资</span>
              <strong class="hm-value">{{ costVisual.total || '—' }} <em>万</em></strong>
            </div>
            <div class="hm-secondary">
              <span class="hm-label">参考地价</span>
              <strong class="hm-price">
                {{ costVisual.price != null ? `¥${costVisual.price.toLocaleString()}/㎡` : '—' }}
              </strong>
            </div>
          </div>

          <!-- 投资构成比例条 -->
          <div class="stacked-cost-block">
            <div class="stacked-bar" aria-hidden="true">
              <span class="sb-equip" :style="{ width: `${costVisual.equipPct}%` }"></span>
              <span class="sb-land" :style="{ width: `${costVisual.landPct}%` }"></span>
            </div>
            <div class="stacked-legend">
              <span><i class="dot is-equip"></i>设备 {{ costVisual.equip }}万 ({{ costVisual.equipPct }}%)</span>
              <span><i class="dot is-land"></i>用地 {{ costVisual.land }}万 ({{ costVisual.landPct }}%)</span>
            </div>
          </div>

          <!-- 地价区间标尺 -->
          <div class="land-ruler-block">
            <div class="lr-head">
              <span>区域地价分位</span>
              <span class="lr-badge">{{ candidate.costPerformanceLabel || '性价比适中' }}</span>
            </div>
            <div class="lr-track" aria-hidden="true">
              <span class="lr-marker" :style="{ left: `${costVisual.priceMarkerPct}%` }"></span>
            </div>
            <div class="lr-ticks">
              <span>低价 ¥1.2k</span>
              <span>中位 ¥2.4k</span>
              <span>高价 ¥3.6k+</span>
            </div>
          </div>
        </section>

        <!-- 2. 周围变电站与配电（图化：供电拓扑微图 + 配变负载警戒条） -->
        <section class="compact-card visual-card" aria-label="周围变电站与配电条件">
          <div class="card-head-row">
            <span class="card-title-with-ico">
              <span class="felt-ico-badge is-blue" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none">
                  <path d="M9 1.8 3.8 9h4l-.8 5.2L12.2 7h-4L9 1.8Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="card-title">周围变电站与配电</span>
            </span>
            <span class="load-pill" :class="substationSummary.marginTone">峰值 {{ substationSummary.peakPct }}</span>
          </div>

          <!-- 供电拓扑微图（点击任意节点均可定位飞至对应变电站或拟建站点） -->
          <div class="power-topo" aria-label="配电接入拓扑">
            <button
              type="button"
              class="pt-node is-clickable"
              title="点击飞至最近 10kV 变电站位置"
              @click="candidate?.coordinates && emit('focus-nearest-substation', candidate.coordinates)"
            >
              <span class="pt-ico is-slate" aria-hidden="true">
                <svg viewBox="0 0 14 14" width="11" height="11" fill="none">
                  <path d="M7 1.8v10.4M4 4.5h6M3.2 7.5h7.6M4.8 12.2 7 9.5l2.2 2.7" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="pt-k">10kV 配网</span>
              <strong>{{ substationSummary.feedSource }}</strong>
            </button>
            <div class="pt-link">
              <span class="pt-dist">{{ candidate.snapDistM != null ? `${candidate.snapDistM}m` : '近接' }}</span>
              <i class="pt-line" aria-hidden="true"></i>
            </div>
            <button
              type="button"
              class="pt-node is-center is-clickable"
              title="点击飞至拟建充电站与箱变选址点"
              @click="candidate?.coordinates && emit('focus-location', { coordinates: candidate.coordinates, zoom: 16.8 })"
            >
              <span class="pt-ico is-blue" aria-hidden="true">
                <svg viewBox="0 0 14 14" width="11" height="11" fill="none">
                  <rect x="2.2" y="3" width="9.6" height="8" rx="1.8" stroke="currentColor" stroke-width="1.25" />
                  <path d="M7.5 4.8 5.4 7.4h2L6.6 9.6l2.1-2.6h-2l.8-2.2Z" fill="currentColor" />
                </svg>
              </span>
              <span class="pt-k">拟配箱变</span>
              <strong>{{ substationSummary.kva }} kVA</strong>
            </button>
            <div class="pt-link is-short">
              <i class="pt-line" aria-hidden="true"></i>
            </div>
            <button
              type="button"
              class="pt-node is-clickable"
              title="点击飞至拟建充电终端位置"
              @click="candidate?.coordinates && emit('focus-location', { coordinates: candidate.coordinates, zoom: 16.8 })"
            >
              <span class="pt-ico is-emerald" aria-hidden="true">
                <svg viewBox="0 0 14 14" width="11" height="11" fill="none">
                  <rect x="3.5" y="2.2" width="5.2" height="9.6" rx="1.4" stroke="currentColor" stroke-width="1.25" />
                  <path d="M8.7 5.2h1.3a1 1 0 0 1 1 1v3.2a1 1 0 0 1-1 1H8.7" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
                </svg>
              </span>
              <span class="pt-k">终端配置</span>
              <strong>{{ props.stationConfig?.gunCount ?? 10 }} 枪</strong>
            </button>
          </div>

          <!-- 配变负载警戒条（85% 警戒刻度线） -->
          <div class="load-gauge-block">
            <div class="lg-track">
              <span
                class="lg-fill"
                :class="substationSummary.marginTone"
                :style="{ width: `${Math.min(100, substationSummary.peakPctValue)}%` }"
              ></span>
              <span class="lg-threshold" title="85% 配变安全警戒线"></span>
            </div>
            <div class="lg-foot">
              <span :class="substationSummary.marginTone">{{ substationSummary.marginText }}</span>
              <span class="lg-station">
                {{ candidateNearestStation.name ? `邻站 ${candidateNearestStation.distM ?? '—'}m` : '周边无紧邻既有站' }}
              </span>
            </div>
          </div>
        </section>

        <!-- 3. 底部简洁并排双按钮（去掉重复的长条蓝按钮） -->
        <div class="action-row">
          <button
            type="button"
            class="secondary-3d-cta"
            title="在 3D 实景中核验周边可用载体、踏勘条件与电网负荷"
            @click="emit('open-3d-preview')"
          >
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
              <path d="M8 2 13.5 5v6L8 14 2.5 11V5L8 2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
              <path d="M8 8v6M8 8l5.5-3M8 8 2.5 5" stroke="currentColor" stroke-width="1.2" />
            </svg>
            <span>3D 实地勘验</span>
          </button>
          <button type="button" class="primary-cta" @click="emit('apply-only-plan', candidate.id)">
            仅看建 {{ candidate.code }}
          </button>
          <button
            v-if="isCustom"
            type="button"
            class="danger-cta"
            @click="emit('remove-custom-candidate', candidate.id)"
          >
            清除
          </button>
        </div>
      </div>

      <!-- Tab 2：充电站参数设置 + 空间筛选条件（从左侧移植至此，统一控制） -->
      <div v-else class="drawer-scroll">
        <!-- 1. 充电站规模与功率参数 -->
        <section class="compact-card" aria-label="充电站建设参数设置">
          <div class="card-head-row">
            <span class="card-title">充电站参数设置</span>
            <span class="param-val">{{ activeStationConfig.totalPowerKw }} kW</span>
          </div>

          <div class="drawer-tier-row">
            <button
              v-for="t in STATION_TIER_OPTIONS"
              :key="t.key"
              type="button"
              class="dt-btn"
              :class="{ 'is-active': activeStationConfig.tier === t.key }"
              @click="emit('select-station-tier', t.key)"
            >
              <strong>{{ t.label.replace('站', '') }}</strong>
              <span>{{ t.key === 'micro' ? '社区边缘' : '避居住区' }}</span>
            </button>
          </div>

          <div class="drawer-spec-row">
            <div class="ds-stepper" title="调整直流充电枪数量（2–32 枪）">
              <button type="button" class="ds-step-btn" :disabled="activeStationConfig.gunCount <= 2" @click="stepGunCount(-2)">−</button>
              <span>{{ activeStationConfig.gunCount }} 枪</span>
              <button type="button" class="ds-step-btn" :disabled="activeStationConfig.gunCount >= 32" @click="stepGunCount(2)">+</button>
            </div>
            <div class="ds-powers" role="group" aria-label="单枪额定功率">
              <button
                v-for="kw in STATION_POWER_OPTIONS"
                :key="kw"
                type="button"
                class="ds-kw-btn"
                :class="{ 'is-active': activeStationConfig.gunPowerKw === kw }"
                @click="selectGunPower(kw)"
              >
                {{ kw }}kW
              </button>
            </div>
          </div>

          <p class="cfg-sub">
            配变 <strong>{{ activeStationConfig.transformerKva }} kVA</strong>
            · 净用地 <strong>≥{{ activeStationConfig.requiredAreaM2 }} ㎡</strong>
            <template v-if="candidate.estimatedTotalCostWan"> · 估投 <strong>{{ candidate.estimatedTotalCostWan }} 万</strong></template>
          </p>
        </section>

        <!-- 2. 空间筛选条件（从左岛移植至此，调整后实时重算地图蓝区轮廓） -->
        <section class="compact-card" aria-label="空间筛选条件设置">
          <div class="card-head-row">
            <span class="card-title">空间筛选条件</span>
            <button type="button" class="link-reset-btn" @click="emit('reset-spatial-filters')">
              恢复默认
            </button>
          </div>

          <div class="filter-field">
            <div class="ff-head">
              <span>缓冲区半径</span>
              <strong>{{ formatRadiusLabel(props.bufferRadiusM) }}</strong>
            </div>
            <div class="pill-grid is-4">
              <button
                v-for="r in SITE_SEARCH_RADIUS_OPTIONS"
                :key="r"
                type="button"
                class="param-pill"
                :class="{ 'is-active': props.bufferRadiusM === r }"
                @click="emit('change-buffer-radius', r)"
              >
                {{ formatRadiusLabel(r) }}
              </button>
            </div>
          </div>

          <div class="filter-field">
            <div class="ff-head">
              <span>参考地价上限</span>
              <strong>{{ props.maxLandPricePerM2 != null ? `≤ ¥${props.maxLandPricePerM2}/㎡` : '不限' }}</strong>
            </div>
            <div class="pill-grid is-5">
              <button
                v-for="opt in SITE_LAND_PRICE_CAP_OPTIONS"
                :key="String(opt.value)"
                type="button"
                class="param-pill is-tight"
                :class="{ 'is-active': props.maxLandPricePerM2 === opt.value }"
                @click="emit('change-max-land-price', opt.value)"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>

          <div class="filter-field">
            <div class="ff-head">
              <span>既有站避让半径</span>
              <strong>{{ props.bufferStationClearanceM }} m</strong>
            </div>
            <div class="pill-grid is-4">
              <button
                v-for="c in SITE_STATION_CLEARANCE_OPTIONS"
                :key="c"
                type="button"
                class="param-pill"
                :class="{ 'is-active': props.bufferStationClearanceM === c }"
                @click="emit('change-station-clearance', c)"
              >
                {{ c }}m
              </button>
            </div>
          </div>

          <p class="baseline-note">{{ baselineSummaryText }}</p>
        </section>

        <!-- 3. 底图形态快捷切换（存在缓冲范围时提供） -->
        <section v-if="isCustom && !isBlocked" class="compact-card">
          <div class="card-head-row">
            <span class="card-title">遥感对照底图</span>
            <span class="meta-tag">{{ ((candidate.buildableAreaKm2 || 0) * 100).toFixed(1) }} 万㎡</span>
          </div>
          <div class="view-switch" role="tablist" aria-label="缓冲区底图形态">
            <button
              v-for="m in SITE_CONTOUR_VIEW_MODES"
              :key="m.key"
              type="button"
              role="tab"
              class="view-btn"
              :class="{ 'is-active': props.contourViewMode === m.key }"
              :aria-selected="props.contourViewMode === m.key"
              @click="emit('change-contour-view-mode', m.key)"
            >
              {{ m.label }}
            </button>
          </div>
        </section>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.site-drawer {
  position: absolute;
  top: var(--nav-float-offset, 60px);
  right: 16px;
  width: 336px;
  max-height: calc(100% - 338px);
  z-index: 22;
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  overflow: hidden;
}

.site-drawer.is-resizing { user-select: none; }

.drawer-width-handle {
  position: absolute;
  top: 12px;
  left: -3px;
  bottom: 12px;
  width: 6px;
  cursor: ew-resize;
  z-index: 2;
}

.drawer-head {
  padding: 11px 13px 9px;
  border-bottom: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.drawer-identity { min-width: 0; flex: 1; }
.drawer-title-row { display: flex; align-items: center; gap: 6px; min-width: 0; }

.badge-chip {
  height: 19px;
  padding: 0 6px;
  border-radius: 5px;
  font-size: 10.5px;
  font-weight: 700;
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}
.badge-chip.is-blue { background: #2563eb; }
.badge-chip.is-emerald { background: #059669; }
.badge-chip.is-red { background: #dc2626; }

.dom-badge {
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(15, 23, 42, 0.06);
  color: #475569;
  font-size: 10px;
  font-weight: 600;
}

.drawer-title {
  font-size: 12.6px;
  font-weight: 700;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drawer-sub { margin: 3px 0 0; font-size: 10.2px; color: #64748b; }

.drawer-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.drawer-3d-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid rgba(37, 99, 235, 0.24);
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.drawer-3d-btn:hover {
  background: rgba(37, 99, 235, 0.16);
  border-color: rgba(37, 99, 235, 0.42);
}

.drawer-close-btn {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.72);
  color: #475569;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
}
.drawer-close-btn:hover { background: rgba(15, 23, 42, 0.06); color: #0f172a; }

.drawer-tabs {
  margin: 8px 12px 0;
  padding: 3px;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.055);
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  flex-shrink: 0;
}

.drawer-tab-btn {
  height: 26px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #64748b;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, box-shadow 140ms ease;
}

.drawer-tab-btn.is-active {
  background: #ffffff;
  color: #1d4ed8;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.09);
}

.drawer-scroll {
  padding: 9px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  overscroll-behavior: contain;
  min-height: 0;
}

/* 单行三列地区概览发丝线条 */
.area-summary-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 6px 4px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: rgba(255, 255, 255, 0.72);
}

.as-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  position: relative;
  padding: 0 4px;
  min-width: 0;
}

.as-cell + .as-cell::before {
  content: '';
  position: absolute;
  left: 0;
  top: 20%;
  bottom: 20%;
  width: 1px;
  background: rgba(15, 23, 42, 0.08);
}

.as-cell span { font-size: 9.4px; color: #64748b; }
.as-cell strong {
  font-size: 12px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.as-cell strong.is-blue { color: #2563eb; }
.as-cell strong.is-emerald { color: #047857; }

.compact-card {
  padding: 9px 10px;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: rgba(255, 255, 255, 0.76);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.card-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.card-title { font-size: 11.4px; font-weight: 700; color: #0f172a; }
.meta-tag { font-size: 9.8px; color: #64748b; font-variant-numeric: tabular-nums; }
.param-val { font-size: 11px; font-weight: 700; color: #2563eb; font-variant-numeric: tabular-nums; }

/* 整合式空间核验（图三精简 hover 展开） */
.verify-summary-pill {
  padding: 1.5px 7px;
  border-radius: 999px;
  font-size: 9.8px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.verify-summary-pill.is-pass { background: rgba(16, 185, 129, 0.12); color: #047857; }
.verify-summary-pill.is-fail { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }

.verify-pill-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.verify-pill {
  height: 23px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid transparent;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10px;
  font-weight: 600;
  cursor: pointer;
  transition: transform 120ms ease, box-shadow 120ms ease, border-color 120ms ease;
}

.verify-pill i { font-style: normal; font-weight: 700; font-size: 9.5px; }
.verify-pill.is-pass { background: rgba(236, 253, 245, 0.9); border-color: rgba(16, 185, 129, 0.24); color: #065f46; }
.verify-pill.is-warn { background: rgba(255, 251, 235, 0.92); border-color: rgba(245, 158, 11, 0.3); color: #92400e; }
.verify-pill.is-fail { background: rgba(254, 242, 242, 0.92); border-color: rgba(239, 68, 68, 0.28); color: #991b1b; }
.verify-pill.is-hovered { box-shadow: 0 2px 8px rgba(15, 23, 42, 0.1); border-color: #2563eb; }

.verify-hover-detail {
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(248, 250, 252, 0.96);
  border: 1px solid rgba(37, 99, 235, 0.2);
  font-size: 10.2px;
  line-height: 1.45;
  color: #334155;
}

.verify-hover-detail strong { display: block; font-size: 10.4px; color: #0f172a; margin-bottom: 2px; }
.verify-hover-detail p { margin: 0; }
.verify-hover-hint { margin: 0; font-size: 9.5px; color: #94a3b8; }

/* 周边可用载体 */
.carrier-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.carrier-col {
  padding: 6px 7px;
  border-radius: 8px;
  background: rgba(248, 250, 252, 0.9);
  border: 1px solid rgba(15, 23, 42, 0.055);
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.carrier-col-head { display: flex; align-items: baseline; justify-content: space-between; gap: 4px; }
.carrier-k { font-size: 9.6px; color: #64748b; white-space: nowrap; }
.carrier-cnt { font-size: 11px; font-weight: 700; color: #2563eb; font-variant-numeric: tabular-nums; }
.carrier-cnt.is-indigo { color: #4f46e5; }
.carrier-list { margin: 0; display: flex; flex-direction: column; gap: 2px; }
.carrier-item { font-size: 9.5px; color: #334155; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.carrier-item em { font-style: normal; color: #64748b; font-variant-numeric: tabular-nums; }
.carrier-empty { margin: 0; font-size: 9.5px; color: #94a3b8; }

/* 紧凑键值行 */
.detail-list { display: flex; flex-direction: column; gap: 4px; }
.detail-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 10.2px; }
.detail-k { color: #64748b; flex-shrink: 0; }
.detail-v {
  color: #0f172a;
  font-weight: 500;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/* 精简 4 芯片踏勘 */
.cc-badge { padding: 1.5px 6px; border-radius: 999px; font-size: 9.6px; font-weight: 700; }
.cc-badge.is-emerald { background: rgba(16, 185, 129, 0.12); color: #047857; }
.cc-badge.is-amber { background: rgba(245, 158, 11, 0.14); color: #b45309; }
.cc-badge.is-red { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }

.compact-check-chips { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }

.cc-chip {
  height: 25px;
  padding: 0 5px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #ffffff;
  font-size: 10px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  cursor: pointer;
}
.cc-dot { width: 5px; height: 5px; border-radius: 50%; flex-shrink: 0; }
.cc-chip.is-emerald { color: #047857; border-color: rgba(16, 185, 129, 0.25); background: rgba(236, 253, 245, 0.72); }
.cc-chip.is-emerald .cc-dot { background: #10b981; }
.cc-chip.is-amber { color: #b45309; border-color: rgba(245, 158, 11, 0.28); background: rgba(255, 251, 235, 0.76); }
.cc-chip.is-amber .cc-dot { background: #f59e0b; }
.cc-chip.is-red { color: #b91c1c; border-color: rgba(239, 68, 68, 0.28); background: rgba(254, 242, 242, 0.8); }
.cc-chip.is-red .cc-dot { background: #ef4444; }

/* Tab 2 充电站参数 + 空间筛选 */
.drawer-tier-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px; }

.dt-btn {
  padding: 6px 4px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.085);
  background: #ffffff;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  cursor: pointer;
}
.dt-btn strong { font-size: 10.6px; color: #0f172a; }
.dt-btn span { font-size: 9px; color: #64748b; }
.dt-btn.is-active { background: rgba(37, 99, 235, 0.1); border-color: #2563eb; }
.dt-btn.is-active strong,
.dt-btn.is-active span { color: #1d4ed8; }

.drawer-spec-row { display: flex; align-items: center; gap: 6px; }

.ds-stepper {
  height: 26px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: #ffffff;
  display: inline-flex;
  align-items: center;
  font-size: 10.5px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.ds-step-btn {
  width: 24px;
  height: 100%;
  border: none;
  background: transparent;
  color: #334155;
  font-size: 13px;
  cursor: pointer;
}
.ds-step-btn:disabled { opacity: 0.35; cursor: not-allowed; }

.ds-powers { flex: 1; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 3px; }

.ds-kw-btn {
  height: 26px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.085);
  background: #ffffff;
  color: #475569;
  font-size: 9.8px;
  font-weight: 600;
  padding: 0 2px;
  cursor: pointer;
}
.ds-kw-btn.is-active { background: #2563eb; border-color: #2563eb; color: #ffffff; }

.cfg-sub { margin: 0; font-size: 10px; color: #64748b; font-variant-numeric: tabular-nums; }
.cfg-sub strong { color: #0f172a; }

.link-reset-btn { border: none; background: transparent; padding: 0; font-size: 10.4px; font-weight: 600; color: #2563eb; cursor: pointer; }
.link-reset-btn:hover { text-decoration: underline; }

.filter-field { display: flex; flex-direction: column; gap: 4px; }
.ff-head { display: flex; align-items: center; justify-content: space-between; font-size: 10.2px; color: #475569; }
.ff-head strong { color: #2563eb; font-weight: 700; font-variant-numeric: tabular-nums; }

.pill-grid { display: grid; gap: 4px; }
.pill-grid.is-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.pill-grid.is-5 { grid-template-columns: repeat(5, minmax(0, 1fr)); }

.param-pill {
  height: 25px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.085);
  background: #ffffff;
  color: #334155;
  font-size: 10.2px;
  font-weight: 600;
  cursor: pointer;
}
.param-pill.is-tight { padding: 0 2px; font-size: 9.6px; }
.param-pill:hover { border-color: rgba(37, 99, 235, 0.32); color: #1d4ed8; }
.param-pill.is-active { background: #2563eb; border-color: #2563eb; color: #ffffff; }

.baseline-note {
  margin: 0;
  padding: 5px 7px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.035);
  font-size: 9.6px;
  line-height: 1.4;
  color: #64748b;
}

.view-switch { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 2px; padding: 2px; border-radius: 8px; background: rgba(15, 23, 42, 0.055); }
.view-btn { height: 24px; border: none; border-radius: 6px; background: transparent; font-size: 10px; font-weight: 500; color: #475569; cursor: pointer; }
.view-btn.is-active { background: rgba(255, 255, 255, 0.92); color: #2563eb; font-weight: 600; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08); }

.visual-card {
  display: flex;
  flex-direction: column;
  gap: 11px;
  border-radius: 14px;
  border: 1px solid rgba(15, 23, 42, 0.065);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.03);
}

.card-title-with-ico {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.felt-ico-badge {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.felt-ico-badge.is-emerald {
  background: rgba(15, 23, 42, 0.06);
  color: #334155;
}

.felt-ico-badge.is-blue {
  background: rgba(37, 99, 235, 0.1);
  color: #2563eb;
}

.hero-metric-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 10px;
}

.hm-primary,
.hm-secondary {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.hm-secondary {
  align-items: flex-end;
}

.hm-label {
  font-size: 10.5px;
  color: #64748b;
}

.hm-value {
  font-size: 20px;
  font-weight: 700;
  color: #0f172a;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}

.hm-value em {
  font-style: normal;
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
}

.hm-price {
  font-size: 13.5px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

/* 成本堆叠条 */
.stacked-cost-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.stacked-bar {
  height: 7px;
  border-radius: 999px;
  overflow: hidden;
  display: flex;
  gap: 2px;
  background: rgba(15, 23, 42, 0.06);
}

.sb-equip {
  background: #2563eb;
  border-radius: 999px 0 0 999px;
}

.sb-land {
  background: #94a3b8;
  border-radius: 0 999px 999px 0;
}

.stacked-legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.stacked-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.dot.is-equip { background: #2563eb; }
.dot.is-land { background: #94a3b8; }

/* 地价区间标尺 */
.land-ruler-block {
  padding-top: 6px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.lr-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: #64748b;
}

.lr-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
  font-weight: 600;
}

.lr-track {
  position: relative;
  height: 6px;
  border-radius: 999px;
  background: linear-gradient(90deg, #e2e8f0 0%, #cbd5e1 100%);
}

.lr-marker {
  position: absolute;
  top: 50%;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #ffffff;
  border: 2.5px solid #2563eb;
  transform: translate(-50%, -50%);
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.16), 0 1px 3px rgba(15, 23, 42, 0.22);
}

.lr-ticks {
  display: flex;
  justify-content: space-between;
  font-size: 9.5px;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
}

/* 供电拓扑微图 */
.load-pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.load-pill.is-emerald { background: rgba(37, 99, 235, 0.09); color: #1d4ed8; }
.load-pill.is-blue { background: rgba(15, 23, 42, 0.06); color: #334155; }
.load-pill.is-amber { background: rgba(180, 83, 9, 0.1); color: #92400e; }

.power-topo {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 8px 6px;
  border-radius: 10px;
  background: rgba(248, 250, 252, 0.92);
  border: 1px solid rgba(15, 23, 42, 0.06);
}

.pt-node {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 6px 7px;
  border-radius: 9px;
  background: #ffffff;
  border: 1px solid rgba(15, 23, 42, 0.065);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  min-width: 0;
}

.pt-node.is-center {
  border-color: rgba(37, 99, 235, 0.24);
  background: rgba(239, 246, 255, 0.78);
}

.pt-ico {
  width: 18px;
  height: 18px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 1px;
}

.pt-ico.is-slate { background: rgba(100, 116, 139, 0.1); color: #475569; }
.pt-ico.is-blue { background: rgba(37, 99, 235, 0.12); color: #2563eb; }
.pt-ico.is-emerald { background: rgba(15, 23, 42, 0.07); color: #334155; }

.pt-k {
  font-size: 9.5px;
  color: #64748b;
  white-space: nowrap;
}

.pt-node strong {
  font-size: 10.5px;
  font-weight: 700;
  color: #0f172a;
  white-space: nowrap;
}

.pt-link {
  flex: 1;
  min-width: 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}

.pt-link.is-short {
  flex: 0.45;
  min-width: 10px;
}

.pt-dist {
  font-size: 9px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.pt-line {
  width: 100%;
  height: 0;
  border-top: 1.5px dashed rgba(37, 99, 235, 0.48);
  position: relative;
}

.pt-line::after {
  content: '';
  position: absolute;
  right: -1px;
  top: -3.5px;
  width: 5px;
  height: 5px;
  border-top: 1.5px solid rgba(37, 99, 235, 0.65);
  border-right: 1.5px solid rgba(37, 99, 235, 0.65);
  transform: rotate(45deg);
}

/* 配变负载警戒条 */
.load-gauge-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.lg-track {
  position: relative;
  height: 7px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.07);
  overflow: visible;
}

.lg-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  transition: width 0.25s ease;
}

.lg-fill.is-emerald { background: #2563eb; }
.lg-fill.is-blue { background: #3b82f6; }
.lg-fill.is-amber { background: #94a3b8; }

.lg-threshold {
  position: absolute;
  left: 85%;
  top: -2px;
  bottom: -2px;
  width: 1.5px;
  background: #64748b;
}

.lg-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
}

.lg-foot .is-emerald { color: #334155; font-weight: 500; }
.lg-foot .is-blue { color: #1d4ed8; font-weight: 500; }
.lg-foot .is-amber { color: #92400e; font-weight: 500; }

.lg-station {
  color: #64748b;
  white-space: nowrap;
}

.action-row { display: flex; gap: 7px; }
.secondary-3d-cta {
  height: 31px;
  padding: 0 11px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  background: #ffffff;
  color: #0f172a;
  font-size: 11.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  white-space: nowrap;
}
.secondary-3d-cta:hover { background: #f8fafc; border-color: rgba(15, 23, 42, 0.28); }
.primary-cta { flex: 1; height: 31px; border: none; border-radius: 9px; background: #2563eb; color: #ffffff; font-size: 11.5px; font-weight: 600; cursor: pointer; }
.primary-cta:hover { background: #1d4ed8; }
.danger-cta { height: 31px; padding: 0 10px; border-radius: 9px; border: 1px solid rgba(220, 38, 38, 0.25); background: rgba(254, 242, 242, 0.8); color: #b91c1c; font-size: 11px; font-weight: 600; cursor: pointer; }
.danger-cta:hover { background: #fee2e2; }
.pt-node.is-clickable {
  cursor: pointer;
  font-family: inherit;
  transition: border-color 0.14s ease, background-color 0.14s ease, transform 0.14s ease, box-shadow 0.14s ease;
}

.pt-node.is-clickable:hover {
  border-color: rgba(37, 99, 235, 0.42);
  background: rgba(239, 246, 255, 0.9);
  transform: translateY(-1px);
  box-shadow: 0 3px 10px rgba(37, 99, 235, 0.12);
}

</style>
