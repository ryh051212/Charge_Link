<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { computeCardResponsiveScale } from '../models/serviceMonitoringSummary.js'
import { computePopoverWireLayout } from '../models/serviceMap.js'

// 服务监控地图右侧按需弹出的「站点条件」浮窗 + 电线连接标注组件（支持自由拖拽位移、拖拉缩放大小与内容自适应）：
// 1. 展示选中站点的真实 S04 属性（交直流枪数、装机功率、营业时间、当前时段电价与可用率），缺失值显示「未知」；
// 2. 支持按住标题栏在地图画布内自由拖拽移动、按住右下角手柄拖拉调节宽高，内部文字与栅格随 --card-scale 等比缩放；
// 3. 使用 SVG 虚线电话线（电线）从浮窗朝向站点的一侧平滑连向地图上的选中充电站坐标点。

const PERIOD_LABELS = {
  early_morning: '凌晨',
  morning: '上午',
  afternoon: '下午',
  night: '夜间',
}

const DEFAULT_CARD_WIDTH = 282
const DEFAULT_CARD_HEIGHT = 272
const MIN_CARD_WIDTH = 224
const MAX_CARD_WIDTH = 460
const MIN_CARD_HEIGHT = 188
const MAX_CARD_HEIGHT = 440
const STAGE_MARGIN = 12
const DEFAULT_RIGHT_OFFSET = 54
const DEFAULT_TOP_OFFSET = 12

const props = defineProps({
  station: {
    type: Object,
    required: true,
  },
  timePeriod: {
    type: String,
    default: 'morning',
  },
  // 选中充电站在 .map-stage 内的实时屏幕像素坐标 { x, y }
  targetPoint: {
    type: Object,
    default: null,
  },
  // .map-stage 容器尺寸 { width, height }
  stageSize: {
    type: Object,
    default: () => ({ width: 800, height: 540 }),
  },
  // 当前情景下该站的 10 分钟纯道路耗时泰森与可重叠影响范围指标（不计排队）
  voronoiMetrics: {
    type: Object,
    default: null,
  },
  // 是否已固定在地图上叠加对比该站的 10 分钟可重叠范围
  isOverlapPinned: {
    type: Boolean,
    default: false,
  },
  // 是否已单独绘制该站的 10 分钟泰森多边形
  isSingleVoronoiActive: {
    type: Boolean,
    default: false,
  },
  // 是否已单独开启该站范围内的 5 类需求 POI 点位显示
  isStationPoiVisible: {
    type: Boolean,
    default: false,
  },
  // 该站泰森区（或 10 分钟服务面）内包含的 POI 数量
  stationPoiCount: {
    type: Number,
    default: 0,
  },
})

const emit = defineEmits([
  'close',
  'focus-station',
  'toggle-pin-overlap',
  'toggle-single-voronoi',
  'toggle-station-poi',
])

const cardEl = ref(null)
// 用户手动拖拽后的坐标；未拖拽前为 null（默认贴靠右上角工具条左侧）
const userPosition = ref(null)
const customWidth = ref(DEFAULT_CARD_WIDTH)
const customHeight = ref(null)
const measuredSize = ref({ width: DEFAULT_CARD_WIDTH, height: DEFAULT_CARD_HEIGHT })
const isDragging = ref(false)
const isResizing = ref(false)

let resizeObserver = null
let activePointerCleanup = null

function clamp(value, min, max) {
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

function formatNullableMetric(value, suffix = '') {
  if (value === null || value === undefined) return '未知'
  return `${value}${suffix}`
}

const stageBounds = computed(() => ({
  width: Math.max(320, Number(props.stageSize?.width) || 800),
  height: Math.max(240, Number(props.stageSize?.height) || 540),
}))

function measureCardSize() {
  if (!cardEl.value) return
  const rect = cardEl.value.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) {
    measuredSize.value = {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    }
  }
}

watch(
  [() => props.station?.id, customWidth, customHeight],
  () => {
    requestAnimationFrame(measureCardSize)
  },
)

const cardScale = computed(() => {
  if (customWidth.value === DEFAULT_CARD_WIDTH && customHeight.value == null) {
    return 1
  }
  return computeCardResponsiveScale({
    width: customWidth.value || DEFAULT_CARD_WIDTH,
    height: customHeight.value || DEFAULT_CARD_HEIGHT,
    baseWidth: DEFAULT_CARD_WIDTH,
    baseHeight: DEFAULT_CARD_HEIGHT,
  })
})

// 计算钳制在地图容器安全边界内的浮窗左上角坐标
const clampedPosition = computed(() => {
  const cardW = customWidth.value || measuredSize.value.width || DEFAULT_CARD_WIDTH
  const cardH = customHeight.value || measuredSize.value.height || DEFAULT_CARD_HEIGHT
  const defaultX = stageBounds.value.width - cardW - DEFAULT_RIGHT_OFFSET
  const defaultY = DEFAULT_TOP_OFFSET
  const rawX = userPosition.value ? userPosition.value.x : defaultX
  const rawY = userPosition.value ? userPosition.value.y : defaultY

  return {
    x: Math.round(clamp(rawX, STAGE_MARGIN, stageBounds.value.width - cardW - STAGE_MARGIN)),
    y: Math.round(clamp(rawY, STAGE_MARGIN, stageBounds.value.height - cardH - STAGE_MARGIN)),
  }
})

const cardStyle = computed(() => {
  const style = {
    left: `${clampedPosition.value.x}px`,
    top: `${clampedPosition.value.y}px`,
    width: `${customWidth.value}px`,
    '--card-scale': String(cardScale.value),
  }
  if (customHeight.value != null) {
    style.height = `${customHeight.value}px`
  }
  return style
})

const wireColor = computed(() => props.station?.statusColor || '#0f766e')

const wireLayout = computed(() => computePopoverWireLayout({
  cardRect: {
    x: clampedPosition.value.x,
    y: clampedPosition.value.y,
    width: customWidth.value || measuredSize.value.width || DEFAULT_CARD_WIDTH,
    height: customHeight.value || measuredSize.value.height || DEFAULT_CARD_HEIGHT,
  },
  targetPoint: props.targetPoint,
  stageSize: stageBounds.value,
}))

function startDrag(event) {
  if (event.button !== 0) return
  if (event.target?.closest?.('button')) return
  event.preventDefault()

  activePointerCleanup?.()
  isDragging.value = true

  const startX = event.clientX
  const startY = event.clientY
  const originX = clampedPosition.value.x
  const originY = clampedPosition.value.y
  const cardW = customWidth.value || measuredSize.value.width || DEFAULT_CARD_WIDTH
  const cardH = customHeight.value || measuredSize.value.height || DEFAULT_CARD_HEIGHT

  function handlePointerMove(moveEvent) {
    const nextX = clamp(
      originX + (moveEvent.clientX - startX),
      STAGE_MARGIN,
      stageBounds.value.width - cardW - STAGE_MARGIN,
    )
    const nextY = clamp(
      originY + (moveEvent.clientY - startY),
      STAGE_MARGIN,
      stageBounds.value.height - cardH - STAGE_MARGIN,
    )
    userPosition.value = { x: nextX, y: nextY }
  }

  function stopDrag() {
    isDragging.value = false
    window.removeEventListener('pointermove', handlePointerMove)
    window.removeEventListener('pointerup', stopDrag)
    window.removeEventListener('pointercancel', stopDrag)
    activePointerCleanup = null
  }

  window.addEventListener('pointermove', handlePointerMove)
  window.addEventListener('pointerup', stopDrag)
  window.addEventListener('pointercancel', stopDrag)
  activePointerCleanup = stopDrag
}

function startResize(event) {
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()

  activePointerCleanup?.()
  measureCardSize()
  isResizing.value = true

  const startX = event.clientX
  const startY = event.clientY
  const startW = customWidth.value || measuredSize.value.width || DEFAULT_CARD_WIDTH
  const startH = customHeight.value || measuredSize.value.height || DEFAULT_CARD_HEIGHT

  function handlePointerMove(moveEvent) {
    const maxW = Math.min(MAX_CARD_WIDTH, stageBounds.value.width - clampedPosition.value.x - STAGE_MARGIN)
    const maxH = Math.min(MAX_CARD_HEIGHT, stageBounds.value.height - clampedPosition.value.y - STAGE_MARGIN)
    customWidth.value = Math.round(clamp(startW + (moveEvent.clientX - startX), MIN_CARD_WIDTH, maxW))
    customHeight.value = Math.round(clamp(startH + (moveEvent.clientY - startY), MIN_CARD_HEIGHT, maxH))
  }

  function stopResize() {
    isResizing.value = false
    window.removeEventListener('pointermove', handlePointerMove)
    window.removeEventListener('pointerup', stopResize)
    window.removeEventListener('pointercancel', stopResize)
    activePointerCleanup = null
    requestAnimationFrame(measureCardSize)
  }

  window.addEventListener('pointermove', handlePointerMove)
  window.addEventListener('pointerup', stopResize)
  window.addEventListener('pointercancel', stopResize)
  activePointerCleanup = stopResize
}

function resetSize() {
  customWidth.value = DEFAULT_CARD_WIDTH
  customHeight.value = null
  requestAnimationFrame(measureCardSize)
}

onMounted(() => {
  measureCardSize()
  if (typeof ResizeObserver !== 'undefined' && cardEl.value) {
    resizeObserver = new ResizeObserver(measureCardSize)
    resizeObserver.observe(cardEl.value)
  }
})

onBeforeUnmount(() => {
  activePointerCleanup?.()
  activePointerCleanup = null
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <div class="station-popover-overlay" aria-live="polite">
    <!-- 虚线电话线（电线）连接图层：从浮窗侧边锚点连向被选中的充电站坐标点 -->
    <svg
      v-if="wireLayout.visible"
      class="station-wire-svg"
      aria-hidden="true"
    >
      <path
        :d="wireLayout.wirePath"
        class="wire-halo"
      />
      <path
        :d="wireLayout.wirePath"
        class="wire-line"
        :style="{ stroke: wireColor }"
      />
      <circle
        :cx="wireLayout.anchorX"
        :cy="wireLayout.anchorY"
        r="3.2"
        class="wire-card-node"
        :style="{ stroke: wireColor }"
      />
      <circle
        :cx="wireLayout.tx"
        :cy="wireLayout.ty"
        r="4.5"
        class="wire-station-node"
        :style="{ fill: wireColor }"
      />
    </svg>

    <aside
      ref="cardEl"
      class="station-detail-card"
      :class="{ 'is-dragging': isDragging, 'is-resizing': isResizing }"
      :style="cardStyle"
      aria-label="站点条件详情"
    >
      <header
        class="detail-head"
        title="按住拖动可调整站点详情卡位置"
        @pointerdown="startDrag"
      >
        <div class="detail-title-group">
          <div class="detail-title-row">
            <span class="drag-grip" aria-hidden="true">⋮⋮</span>
            <h3 class="detail-title">{{ props.station.name }}</h3>
          </div>
          <span
            class="detail-status-badge"
            :style="{
              backgroundColor: props.station.statusBadgeBg,
              borderColor: props.station.statusBadgeBorder,
              color: props.station.statusBadgeText,
            }"
          >
            {{ props.station.statusLabel }}
          </span>
        </div>
        <button
          type="button"
          class="detail-close-btn"
          aria-label="关闭站点详情"
          @click="emit('close')"
        >
          ×
        </button>
      </header>

      <p v-if="props.station.address" class="detail-address">
        {{ props.station.address }}
      </p>

      <div class="detail-grid">
        <div class="detail-cell">
          <span class="cell-label">交直流枪数</span>
          <strong class="cell-value">
            快 {{ formatNullableMetric(props.station.dcGuns) }} · 慢 {{ formatNullableMetric(props.station.acGuns) }}
          </strong>
        </div>
        <div class="detail-cell">
          <span class="cell-label">装机功率</span>
          <strong class="cell-value">
            {{ formatNullableMetric(props.station.installedPowerKw, ' kW') }}
          </strong>
        </div>
        <div class="detail-cell">
          <span class="cell-label">营业时间</span>
          <strong class="cell-value">
            {{ props.station.openingHours || '未知' }}
          </strong>
        </div>
        <div class="detail-cell">
          <span class="cell-label">{{ PERIOD_LABELS[props.timePeriod] || '当前' }}电价</span>
          <strong class="cell-value">
            {{ props.station.currentPeriodPrice != null ? `${props.station.currentPeriodPrice.toFixed(2)} 元/度` : '未知' }}
          </strong>
        </div>
      </div>

      <div class="detail-meta-row">
        <span>可用率：{{ props.station.availabilityRate != null ? `${(props.station.availabilityRate * 100).toFixed(1)}%` : '未知' }}</span>
        <span>{{ props.station.isSimulated ? '情景补全数据' : '原始观测' }}</span>
      </div>

      <div v-if="props.station.roadAnnotation" class="road-annotation-box">
        <div class="road-ann-head">
          <span class="road-ann-title">路网服务能力标注</span>
          <span
            class="road-cap-badge"
            :class="`is-${props.station.roadAnnotation.serviceCapabilityTone}`"
          >
            {{ props.station.roadAnnotation.serviceCapabilityLabel }}
          </span>
        </div>
        <div class="road-ann-grid">
          <div class="road-ann-item">
            <span class="cell-label">接入道路</span>
            <strong class="road-ann-val">
              {{ props.station.roadAnnotation.snappedRoadName || props.station.roadAnnotation.snappedHighwayLabel || '未知' }}
            </strong>
          </div>
          <div class="road-ann-item">
            <span class="cell-label">站周 500m 路况</span>
            <strong class="road-ann-val" :style="{ color: props.station.roadAnnotation.nearbyBadgeText }">
              {{ props.station.roadAnnotation.nearbyAvgSpeedKmh != null
                ? `${props.station.roadAnnotation.nearbyAvgSpeedKmh} km/h · ${props.station.roadAnnotation.nearbyStatusLabel}`
                : '未知' }}
            </strong>
          </div>
          <div class="road-ann-item">
            <span class="cell-label">10分钟可达路网</span>
            <strong class="road-ann-val">
              {{ props.station.roadAnnotation.reachable10MinRoadKm != null
                ? `${props.station.roadAnnotation.reachable10MinRoadKm} km`
                : '未知' }}
              <template v-if="props.station.roadAnnotation.peakShrinkPct > 0">
                （-{{ props.station.roadAnnotation.peakShrinkPct }}%）
              </template>
            </strong>
          </div>
          <div class="road-ann-item">
            <span class="cell-label">10分钟可达 POI</span>
            <strong class="road-ann-val">
              {{ props.station.roadAnnotation.reachable10MinPoiCount != null
                ? `${props.station.roadAnnotation.reachable10MinPoiCount} 处`
                : '未知' }}
            </strong>
          </div>
          <div v-if="props.voronoiMetrics?.hasServiceArea" class="road-ann-item">
            <span class="cell-label">10分可重叠范围</span>
            <strong class="road-ann-val">
              {{ props.voronoiMetrics.serviceAreaKm2 }} km²（{{ props.voronoiMetrics.serviceCoveragePct }}%）
            </strong>
          </div>
          <div v-if="props.voronoiMetrics" class="road-ann-item">
            <span class="cell-label">泰森主导区(无排队)</span>
            <strong class="road-ann-val">
              {{ props.voronoiMetrics.hasVoronoiRegion
                ? `${props.voronoiMetrics.voronoiAreaKm2} km² · ${props.voronoiMetrics.voronoiAvgTravelMin}分`
                : '紧邻更近站' }}
            </strong>
          </div>
        </div>
      </div>

      <div class="detail-actions">
        <button
          v-if="props.voronoiMetrics?.hasVoronoiRegion || props.voronoiMetrics?.hasServiceArea"
          type="button"
          class="detail-action-btn"
          :class="{ 'is-pinned': props.isSingleVoronoiActive }"
          :title="props.isSingleVoronoiActive ? '取消单独绘制该站泰森多边形' : '仅绘制该站的 10 分钟纯道路耗时泰森多边形'"
          @click="emit('toggle-single-voronoi', props.station.id)"
        >
          {{ props.isSingleVoronoiActive ? '取消单站' : '单站泰森' }}
        </button>
        <button
          v-if="props.voronoiMetrics?.hasVoronoiRegion || props.voronoiMetrics?.hasServiceArea"
          type="button"
          class="detail-action-btn"
          :class="{ 'is-poi-active': props.isStationPoiVisible }"
          :disabled="props.stationPoiCount === 0"
          :title="props.stationPoiCount > 0
            ? (props.isStationPoiVisible ? '隐藏该站泰森范围内的 POI 点位' : '单独显示该站泰森范围内的 5 类 POI 点位')
            : '该站泰森范围内暂无 POI 点位'"
          @click="emit('toggle-station-poi', props.station.id)"
        >
          {{ props.isStationPoiVisible ? `隐藏POI(${props.stationPoiCount})` : `本站POI(${props.stationPoiCount})` }}
        </button>
        <button
          v-if="props.voronoiMetrics?.hasServiceArea"
          type="button"
          class="detail-action-btn"
          :class="{ 'is-pinned': props.isOverlapPinned }"
          :title="props.isOverlapPinned ? '取消固定该站的 10 分钟重叠范围' : '固定该站 10 分钟影响范围，继续点击其他站对比重叠区域'"
          @click="emit('toggle-pin-overlap', props.station.id)"
        >
          {{ props.isOverlapPinned ? '取消叠图' : '叠图对比' }}
        </button>
        <button
          type="button"
          class="detail-action-btn"
          @click="emit('focus-station', props.station)"
        >
          定位
        </button>
      </div>

      <div
        class="detail-resize-handle"
        role="separator"
        aria-label="拖拽调节站点详情卡大小"
        title="拖拽调节卡片大小（双击恢复默认）"
        @pointerdown="startResize"
        @dblclick="resetSize"
      >
        <svg viewBox="0 0 12 12" class="resize-icon" aria-hidden="true">
          <path d="M10.5 2.5 2.5 10.5M10.5 6.5 6.5 10.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
        </svg>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.station-popover-overlay {
  position: absolute;
  inset: 0;
  z-index: 13;
  pointer-events: none;
}

.station-wire-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}

.wire-halo {
  fill: none;
  stroke: rgba(255, 255, 255, 0.9);
  stroke-width: 3.6;
  stroke-dasharray: 5 4;
  stroke-linecap: round;
}

.wire-line {
  fill: none;
  stroke: #0f766e;
  stroke-width: 1.85;
  stroke-dasharray: 5 4;
  stroke-linecap: round;
}

.wire-card-node {
  fill: #ffffff;
  stroke: #0f766e;
  stroke-width: 1.8;
}

.wire-station-node {
  fill: #0f766e;
  stroke: #ffffff;
  stroke-width: 1.8;
}

.station-detail-card {
  --card-scale: 1;
  position: absolute;
  padding: calc(12px * var(--card-scale)) calc(14px * var(--card-scale));
  border: 1px solid var(--border-strong, rgba(15, 23, 42, 0.14));
  border-radius: var(--radius-card, 12px);
  background: rgba(255, 255, 255, 0.98);
  box-shadow: var(--shadow-popover, 0 8px 24px rgba(15, 23, 42, 0.12));
  backdrop-filter: blur(6px);
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  overflow: hidden;
}

.station-detail-card.is-dragging,
.station-detail-card.is-resizing {
  user-select: none;
  border-color: var(--accent, #0f766e);
  box-shadow: 0 14px 32px rgba(15, 23, 42, 0.18);
}

.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  cursor: grab;
}

.station-detail-card.is-dragging .detail-head {
  cursor: grabbing;
}

.detail-title-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.detail-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.drag-grip {
  font-size: calc(12px * var(--card-scale));
  line-height: 1;
  color: #94a3b8;
  letter-spacing: -1px;
  user-select: none;
  flex-shrink: 0;
}

.detail-title {
  margin: 0;
  font-size: calc(13px * var(--card-scale));
  font-weight: 600;
  color: var(--text-primary, #111827);
  line-height: 1.35;
}

.detail-status-badge {
  align-self: flex-start;
  padding: 1px calc(7px * var(--card-scale));
  border: 1px solid;
  border-radius: var(--radius-tag, 6px);
  font-size: calc(11px * var(--card-scale));
  font-weight: 600;
}

.detail-close-btn {
  border: none;
  background: transparent;
  font-size: calc(16px * var(--card-scale));
  line-height: 1;
  color: #64748b;
  cursor: pointer;
  padding: 0 2px;
}

.detail-address {
  margin: calc(5px * var(--card-scale)) 0 0;
  font-size: calc(11.5px * var(--card-scale));
  color: #64748b;
  line-height: 1.4;
}

.detail-grid {
  margin-top: calc(8px * var(--card-scale));
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: calc(6px * var(--card-scale));
}

.detail-cell {
  padding: calc(6px * var(--card-scale)) calc(8px * var(--card-scale));
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cell-label {
  font-size: calc(10.5px * var(--card-scale));
  color: #64748b;
}

.cell-value {
  font-size: calc(12px * var(--card-scale));
  font-weight: 600;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.detail-meta-row {
  margin-top: calc(7px * var(--card-scale));
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: calc(11px * var(--card-scale));
  color: #64748b;
}

.detail-actions {
  margin-top: calc(7px * var(--card-scale));
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 5px;
}

.detail-action-btn {
  height: calc(25px * var(--card-scale));
  padding: 0 calc(8px * var(--card-scale));
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #ffffff;
  font-size: calc(11px * var(--card-scale));
  font-weight: 600;
  color: #0f766e;
  white-space: nowrap;
  cursor: pointer;
}

.detail-action-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.detail-action-btn:hover:not(:disabled) {
  background: #f0fdfa;
  border-color: #0f766e;
}

.detail-action-btn.is-pinned {
  background: #0f766e;
  border-color: #0f766e;
  color: #ffffff;
}

.detail-action-btn.is-poi-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.road-annotation-box {
  margin-top: calc(7px * var(--card-scale));
  padding: calc(7px * var(--card-scale)) calc(8px * var(--card-scale));
  border: 1px solid #dbe4ee;
  border-radius: 8px;
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: calc(5px * var(--card-scale));
}

.road-ann-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.road-ann-title {
  font-size: calc(10.5px * var(--card-scale));
  font-weight: 700;
  color: #334155;
}

.road-cap-badge {
  padding: 1px calc(6px * var(--card-scale));
  border-radius: 999px;
  font-size: calc(10px * var(--card-scale));
  font-weight: 600;
  white-space: nowrap;
}

.road-cap-badge.is-strong {
  background: #ecfdf5;
  color: #047857;
}

.road-cap-badge.is-steady {
  background: #f0f9ff;
  color: #0369a1;
}

.road-cap-badge.is-caution {
  background: #fffbeb;
  color: #b45309;
}

.road-cap-badge.is-limited {
  background: #f1f5f9;
  color: #475569;
}

.road-cap-badge.is-unavailable {
  background: #fef2f2;
  color: #b91c1c;
}

.road-cap-badge.is-review {
  background: #fff7ed;
  color: #92400e;
}

.road-ann-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: calc(4px * var(--card-scale));
}

.road-ann-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.road-ann-val {
  font-size: calc(11px * var(--card-scale));
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.detail-resize-handle {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 15px;
  height: 15px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #94a3b8;
  cursor: nwse-resize;
  border-radius: 4px;
  opacity: 0.75;
  transition: opacity 0.15s ease, color 0.15s ease;
}

.detail-resize-handle:hover {
  opacity: 1;
  color: #0f766e;
}

.resize-icon {
  width: 11px;
  height: 11px;
}
</style>
