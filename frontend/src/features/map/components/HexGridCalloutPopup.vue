<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

// 六边形点击详情浮窗 + 电线连接标注组件：
// - 初始化固定在地图左上侧（无论点击哪个六边形都在当前固定位置展示，不随点击位置乱跳）；
// - 支持拖拽标题栏调整位置、拖拽右下角手柄调节宽高；
// - 尺寸随地图缩放层级（zoom）等比例平滑缩放，并始终钳制在 .map-stage 边界内；
// - 使用 SVG 虚线电线从弹窗朝向六边形的一侧边缘连向被点击六边形的屏幕中心。

const BASE_ZOOM = 12.2
const DEFAULT_BASE_WIDTH = 228
const INITIAL_POSITION = { x: 12, y: 56 }
const STAGE_MARGIN = 12

const props = defineProps({
  selectedGrid: {
    type: Object,
    required: true,
  },
  gridDetail: {
    type: Object,
    default: null,
  },
  poisLoading: {
    type: Boolean,
    default: false,
  },
  poisError: {
    type: String,
    default: '',
  },
  stationsLoading: {
    type: Boolean,
    default: false,
  },
  stationsError: {
    type: String,
    default: '',
  },
  // 当前地图缩放层级，用于驱动浮窗随地图缩放联动变化
  zoom: {
    type: Number,
    default: BASE_ZOOM,
  },
  // 选中六边形中心在 .map-stage 内的像素坐标 { x, y }
  targetPoint: {
    type: Object,
    default: null,
  },
  // .map-stage 容器尺寸 { width, height }
  stageSize: {
    type: Object,
    default: () => ({ width: 800, height: 540 }),
  },
})

const emit = defineEmits([
  'close',
  'retry-pois',
  'retry-stations',
])

const cardEl = ref(null)

// 弹窗基准位置与基准尺寸（基准尺寸按 BASE_ZOOM 下的像素记录，实际展示时随 zoomScale 等比缩放）
const userPosition = ref({ ...INITIAL_POSITION })
const baseWidth = ref(DEFAULT_BASE_WIDTH)
const baseHeight = ref(null)
const measuredCardSize = ref({ width: DEFAULT_BASE_WIDTH, height: 140 })
const isDragging = ref(false)
const isResizing = ref(false)

let resizeObserver = null
let activePointerCleanup = null

function clamp(value, min, max) {
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

// 地图缩放比例因子：zoom 增大时弹窗略微放大，缩小时等比紧凑，范围限制在 0.85 ~ 1.15 之间，避免放大后过大遮挡地图
const zoomScale = computed(() => {
  const safeZoom = Number.isFinite(props.zoom) ? props.zoom : BASE_ZOOM
  return clamp(2 ** ((safeZoom - BASE_ZOOM) * 0.08), 0.85, 1.15)
})

const stageBounds = computed(() => ({
  width: Math.max(320, props.stageSize?.width || 800),
  height: Math.max(240, props.stageSize?.height || 540),
}))

// 根据 zoomScale 计算当前展示宽高，并保证不超过地图容器安全范围
const displayWidth = computed(() => {
  const maxW = Math.max(190, stageBounds.value.width - STAGE_MARGIN * 2)
  return Math.round(clamp(baseWidth.value * zoomScale.value, 180, maxW))
})

const displayHeight = computed(() => {
  if (baseHeight.value == null) return null
  const maxH = Math.max(120, stageBounds.value.height - STAGE_MARGIN * 2)
  return Math.round(clamp(baseHeight.value * zoomScale.value, 116, maxH))
})

// 实时测量弹窗当前渲染宽高（覆盖自动高度与手动调高度两种模式）
function measureCardSize() {
  if (!cardEl.value) return
  const rect = cardEl.value.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) {
    measuredCardSize.value = {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    }
  }
}

watch(
  [() => props.selectedGrid?.gridId, displayWidth, displayHeight],
  () => {
    requestAnimationFrame(measureCardSize)
  },
)

// 将用户定位坐标安全钳制到当前容器内部（不覆盖 userPosition 本身，缩放回退时能恢复原位）
const clampedPosition = computed(() => {
  const cardW = displayWidth.value || measuredCardSize.value.width
  const cardH = displayHeight.value ?? measuredCardSize.value.height
  return {
    x: Math.round(clamp(userPosition.value.x, STAGE_MARGIN, stageBounds.value.width - cardW - STAGE_MARGIN)),
    y: Math.round(clamp(userPosition.value.y, STAGE_MARGIN, stageBounds.value.height - cardH - STAGE_MARGIN)),
  }
})

// 弹窗样式：定位 + 随地图缩放的字号/内边距比例变量 + 宽高约束
const cardStyle = computed(() => {
  const maxAutoHeight = Math.max(180, stageBounds.value.height - clampedPosition.value.y - STAGE_MARGIN)
  const style = {
    left: `${clampedPosition.value.x}px`,
    top: `${clampedPosition.value.y}px`,
    width: `${displayWidth.value}px`,
    '--popup-scale': zoomScale.value.toFixed(3),
  }
  if (displayHeight.value != null) {
    style.height = `${displayHeight.value}px`
  } else {
    style.maxHeight = `${maxAutoHeight}px`
  }
  return style
})

// 计算弹窗四条边到六边形中心的射线锚点与贝塞尔虚线电线路径
const wireLayout = computed(() => {
  const hasTarget = props.targetPoint
    && Number.isFinite(props.targetPoint.x)
    && Number.isFinite(props.targetPoint.y)

  if (!hasTarget) {
    return { visible: false }
  }

  const stageW = stageBounds.value.width
  const stageH = stageBounds.value.height
  const hx = props.targetPoint.x
  const hy = props.targetPoint.y

  const targetInStage = hx >= -24 && hx <= stageW + 24 && hy >= -24 && hy <= stageH + 24
  if (!targetInStage) {
    return { visible: false }
  }

  const left = clampedPosition.value.x
  const top = clampedPosition.value.y
  const width = measuredCardSize.value.width || displayWidth.value
  const height = displayHeight.value ?? measuredCardSize.value.height

  // 若六边形中心刚好被弹窗本体遮住，不画内部穿心线，仅在弹窗外可见时绘制电线
  const insideCard = hx >= left && hx <= left + width && hy >= top && hy <= top + height
  if (insideCard) {
    return { visible: false }
  }

  const cx = left + width / 2
  const cy = top + height / 2
  const dx = hx - cx
  const dy = hy - cy
  const halfW = Math.max(1, width / 2)
  const halfH = Math.max(1, height / 2)
  const cornerInset = Math.min(24, halfW * 0.4, halfH * 0.4)

  let anchorX
  let anchorY
  let isHorizontalExit

  // 按弹窗中心指向六边形中心的射线比例决定从哪一条边引出电线
  if (Math.abs(dx) / halfW >= Math.abs(dy) / halfH) {
    isHorizontalExit = true
    anchorX = dx >= 0 ? left + width : left
    const t = Math.abs(dx) > 1e-3 ? halfW / Math.abs(dx) : 0
    anchorY = clamp(cy + dy * t, top + cornerInset, top + height - cornerInset)
  } else {
    isHorizontalExit = false
    anchorY = dy >= 0 ? top + height : top
    const t = Math.abs(dy) > 1e-3 ? halfH / Math.abs(dy) : 0
    anchorX = clamp(cx + dx * t, left + cornerInset, left + width - cornerInset)
  }

  let wirePath
  if (isHorizontalExit) {
    const ctrlDx = (hx - anchorX) * 0.48
    wirePath = `M ${anchorX.toFixed(1)} ${anchorY.toFixed(1)} C ${(anchorX + ctrlDx).toFixed(1)} ${anchorY.toFixed(1)}, ${(hx - ctrlDx).toFixed(1)} ${hy.toFixed(1)}, ${hx.toFixed(1)} ${hy.toFixed(1)}`
  } else {
    const ctrlDy = (hy - anchorY) * 0.48
    wirePath = `M ${anchorX.toFixed(1)} ${anchorY.toFixed(1)} C ${anchorX.toFixed(1)} ${(anchorY + ctrlDy).toFixed(1)}, ${hx.toFixed(1)} ${(hy - ctrlDy).toFixed(1)}, ${hx.toFixed(1)} ${hy.toFixed(1)}`
  }

  return {
    visible: true,
    anchorX,
    anchorY,
    hx,
    hy,
    wirePath,
  }
})

// 拖拽弹窗标题栏调整位置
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
  const cardW = measuredCardSize.value.width || displayWidth.value
  const cardH = displayHeight.value ?? measuredCardSize.value.height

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

// 拖拽右下角手柄调整弹窗大小（换算回基准尺寸存储，以便之后缩放地图仍能同比例联动）
function startResize(event) {
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()

  activePointerCleanup?.()
  isResizing.value = true

  const startX = event.clientX
  const startY = event.clientY
  const startW = measuredCardSize.value.width || displayWidth.value
  const startH = measuredCardSize.value.height || 184
  const scale = zoomScale.value || 1

  function handlePointerMove(moveEvent) {
    const maxW = Math.max(210, stageBounds.value.width - clampedPosition.value.x - STAGE_MARGIN)
    const maxH = Math.max(120, stageBounds.value.height - clampedPosition.value.y - STAGE_MARGIN)
    const nextW = clamp(startW + (moveEvent.clientX - startX), 196, maxW)
    const nextH = clamp(startH + (moveEvent.clientY - startY), 116, maxH)
    baseWidth.value = nextW / scale
    baseHeight.value = nextH / scale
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

// 聚焦空间比较指标（不展示 POI 数量、时段或重复站点列表）
const rankParts = computed(() => {
  if (props.poisLoading) return { main: '加载中', total: '' }
  if (props.poisError || !props.gridDetail?.poisLoaded) return { main: '待计算', total: '' }
  const rank = props.gridDetail.demandRank
  const total = props.gridDetail.totalGridCount
  if (typeof rank !== 'number' || typeof total !== 'number' || total <= 0) {
    return { main: '—', total: '' }
  }
  return { main: `第 ${rank}`, total: ` / ${total} 格` }
})

const stationLoaded = computed(() => Boolean(props.gridDetail?.stationsLoaded) && !props.stationsError)
const stationCount = computed(() => (
  Array.isArray(props.gridDetail?.stations) ? props.gridDetail.stations.length : null
))

const supplyLoadSummary = computed(() => {
  if (props.stationsLoading) {
    return { value: '读取中', unit: '', sub: '正在统计站点', isAlert: false, canRetry: false }
  }
  if (props.stationsError) {
    return { value: '读取失败', unit: '', sub: '点击重试站点', isAlert: true, canRetry: true }
  }
  if (!stationLoaded.value || stationCount.value == null) {
    return { value: '待读取', unit: '', sub: '站点尚未就绪', isAlert: false, canRetry: false }
  }
  const ownerScale = props.gridDetail?.estimatedOwnerScale
  const ownersReady = props.gridDetail?.poisLoaded && typeof ownerScale === 'number' && Number.isFinite(ownerScale)
  if (stationCount.value === 0) {
    return {
      value: '暂无既设站',
      unit: '',
      sub: ownersReady ? `空白格 · 约 ${ownerScale.toFixed(1)} 辆` : '空白格待覆盖',
      isAlert: true,
      canRetry: false,
    }
  }
  if (!ownersReady) {
    return { value: `${stationCount.value}`, unit: '站', sub: '车主估算待就绪', isAlert: false, canRetry: false }
  }
  return {
    value: `${(ownerScale / stationCount.value).toFixed(1)}`,
    unit: '辆/站',
    sub: `共 ${stationCount.value} 站分担`,
    isAlert: false,
    canRetry: false,
  }
})

const benchmarkSummary = computed(() => {
  if (props.poisLoading) {
    return { ready: false, text: '均值对比计算中…', gridPercent: 0, meanPercent: 0, deltaPositive: false }
  }
  if (props.poisError || !props.gridDetail?.poisLoaded) {
    return { ready: false, text: props.poisError || '需求对照待计算', gridPercent: 0, meanPercent: 0, deltaPositive: false }
  }
  const index = props.gridDetail.demandIndex
  const mean = props.gridDetail.districtMeanIndex
  if (typeof index !== 'number' || typeof mean !== 'number') {
    return { ready: false, text: '需求对照待计算', gridPercent: 0, meanPercent: 0, deltaPositive: false }
  }
  const diff = Number((index - mean).toFixed(1))
  let diffLabel = '持平均值'
  if (diff > 0) diffLabel = `高于均值 +${diff.toFixed(1)}`
  if (diff < 0) diffLabel = `低于均值 -${Math.abs(diff).toFixed(1)}`
  return {
    ready: true,
    meanText: `全区均值 ${mean.toFixed(1)}`,
    diffLabel,
    deltaPositive: diff > 0,
    gridPercent: Math.min(100, Math.max(0, index)),
    meanPercent: Math.min(100, Math.max(0, mean)),
  }
})
</script>

<template>
  <div class="callout-overlay" aria-live="polite">
    <!-- 电线连接标注图层：虚线从弹窗当前侧边锚点连向被选中六边形中心 -->
    <svg
      v-if="wireLayout.visible"
      class="callout-wire-svg"
      aria-hidden="true"
    >
      <path
        :d="wireLayout.wirePath"
        class="wire-halo"
      />
      <path
        :d="wireLayout.wirePath"
        class="wire-line"
      />
      <circle
        :cx="wireLayout.anchorX"
        :cy="wireLayout.anchorY"
        r="3.2"
        class="wire-popup-node"
      />
      <circle
        :cx="wireLayout.hx"
        :cy="wireLayout.hy"
        r="4.5"
        class="wire-hex-node"
      />
    </svg>

    <!-- 弹窗卡片主体（初始固定位置，可拖拽移动、可调大小，并随地图 zoom 等比缩放） -->
    <article
      ref="cardEl"
      class="hex-popup-card"
      :class="{ 'is-dragging': isDragging, 'is-resizing': isResizing }"
      :style="cardStyle"
      role="dialog"
      :aria-label="`已选网格 ${props.selectedGrid.gridId} 详情`"
    >
      <header
        class="popup-header"
        title="按住拖动可调整弹窗位置"
        @pointerdown="startDrag"
      >
        <div class="popup-title-wrap">
          <span class="drag-grip" aria-hidden="true">⋮⋮</span>
          <h3 class="popup-title">{{ props.selectedGrid.gridId }}</h3>
          <span
            v-if="props.gridDetail?.dominantZone"
            class="popup-zone-chip"
            :style="{
              color: props.gridDetail.dominantZone.color,
              backgroundColor: `${props.gridDetail.dominantZone.color}16`,
            }"
          >
            {{ props.gridDetail.dominantZone.label }}
          </span>
        </div>
        <button
          type="button"
          class="popup-close-btn"
          title="关闭弹窗并取消选中"
          aria-label="关闭网格弹窗"
          @click="emit('close')"
        >
          ×
        </button>
      </header>

      <!-- 核心空间对比：全区排位 & 站均情景负荷 -->
      <div class="diag-kpi-grid">
        <div class="diag-kpi-cell">
          <span class="diag-kpi-label">全区需求排位</span>
          <div class="diag-val-row">
            <strong class="diag-kpi-val is-rank">{{ rankParts.main }}</strong>
            <span v-if="rankParts.total" class="diag-kpi-unit">{{ rankParts.total }}</span>
          </div>
          <span class="diag-kpi-sub">{{ benchmarkSummary.ready ? benchmarkSummary.meanText : '研究区同尺度' }}</span>
        </div>

        <span class="diag-kpi-sep" aria-hidden="true"></span>

        <div class="diag-kpi-cell">
          <span class="diag-kpi-label">站均负荷(情景)</span>
          <div class="diag-val-row">
            <strong class="diag-kpi-val" :class="{ 'is-alert': supplyLoadSummary.isAlert }">
              {{ supplyLoadSummary.value }}
            </strong>
            <span v-if="supplyLoadSummary.unit" class="diag-kpi-unit">{{ supplyLoadSummary.unit }}</span>
          </div>
          <button
            v-if="supplyLoadSummary.canRetry"
            type="button"
            class="diag-retry-link"
            @click="emit('retry-stations')"
          >
            {{ supplyLoadSummary.sub }}
          </button>
          <span v-else class="diag-kpi-sub">{{ supplyLoadSummary.sub }}</span>
        </div>
      </div>

      <!-- 简洁全区均值标尺对比条 -->
      <div class="benchmark-block">
        <div v-if="props.poisError" class="benchmark-error">
          <span>{{ props.poisError }}</span>
          <button type="button" class="detail-retry-btn" @click="emit('retry-pois')">重试</button>
        </div>
        <template v-else-if="benchmarkSummary.ready">
          <div class="benchmark-head">
            <span class="benchmark-label">与全区均值对比</span>
            <span class="benchmark-delta" :class="{ 'is-positive': benchmarkSummary.deltaPositive }">
              {{ benchmarkSummary.diffLabel }}
            </span>
          </div>
          <div
            class="benchmark-track"
            :title="`当前指数 ${benchmarkSummary.gridPercent.toFixed(1)}，${benchmarkSummary.meanText}`"
          >
            <span
              class="benchmark-fill"
              :style="{ width: `${benchmarkSummary.gridPercent}%` }"
            ></span>
            <span
              class="benchmark-mean-pin"
              :style="{ left: `${benchmarkSummary.meanPercent}%` }"
              aria-hidden="true"
            ></span>
          </div>
        </template>
        <p v-else class="benchmark-pending">{{ benchmarkSummary.text }}</p>
      </div>

      <!-- 右下角尺寸调节手柄 -->
      <div
        class="popup-resize-handle"
        role="separator"
        aria-label="拖拽调节弹窗大小"
        title="拖拽调节弹窗大小"
        @pointerdown="startResize"
      >
        <svg viewBox="0 0 12 12" class="resize-icon" aria-hidden="true">
          <path d="M10.5 2.5 2.5 10.5M10.5 6.5 6.5 10.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
        </svg>
      </div>
    </article>
  </div>
</template>

<style scoped>
.callout-overlay {
  position: absolute;
  inset: 0;
  z-index: 4;
  pointer-events: none;
}

.callout-wire-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}

.wire-halo {
  fill: none;
  stroke: rgba(255, 255, 255, 0.88);
  stroke-width: 3.6;
  stroke-dasharray: 5 4;
  stroke-linecap: round;
}

.wire-line {
  fill: none;
  stroke: #c77a38;
  stroke-width: 1.8;
  stroke-dasharray: 5 4;
  stroke-linecap: round;
}

.wire-popup-node {
  fill: #ffffff;
  stroke: #c77a38;
  stroke-width: 1.8;
}

.wire-hex-node {
  fill: #d97706;
  stroke: #ffffff;
  stroke-width: 1.8;
}

.hex-popup-card {
  --popup-scale: 1;
  position: absolute;
  display: flex;
  flex-direction: column;
  padding: calc(10px * var(--popup-scale)) calc(12px * var(--popup-scale)) calc(11px * var(--popup-scale));
  border: 1.5px solid #9dc1d7;
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.98);
  box-shadow: 0 8px 22px rgba(15, 35, 58, 0.13);
  pointer-events: auto;
  box-sizing: border-box;
  overflow: hidden;
  transition: width 0.08s ease-out;
}

.hex-popup-card.is-dragging,
.hex-popup-card.is-resizing {
  user-select: none;
  transition: none;
  box-shadow: 0 14px 32px rgba(15, 35, 58, 0.2);
}

.popup-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: grab;
  flex-shrink: 0;
}

.hex-popup-card.is-dragging .popup-header {
  cursor: grabbing;
}

.popup-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.drag-grip {
  font-size: calc(12px * var(--popup-scale));
  line-height: 1;
  color: #94a3b8;
  letter-spacing: -1px;
  user-select: none;
}

.popup-title {
  margin: 0;
  font-size: calc(14.5px * var(--popup-scale));
  font-weight: 700;
  color: #0f3548;
  letter-spacing: 0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.popup-close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #5b7285;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.popup-close-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
}

.popup-zone-chip {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: calc(10px * var(--popup-scale));
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.diag-kpi-grid {
  display: flex;
  align-items: center;
  gap: calc(8px * var(--popup-scale));
  margin-top: calc(8px * var(--popup-scale));
  padding: calc(7px * var(--popup-scale)) calc(8px * var(--popup-scale));
  border-radius: 9px;
  background: #f8fafc;
  border: 1px solid #e8eef5;
  flex-shrink: 0;
}

.diag-kpi-cell {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.diag-kpi-sep {
  width: 1px;
  height: 30px;
  background: #e2e8f0;
  flex-shrink: 0;
}

.diag-kpi-label {
  font-size: calc(10px * var(--popup-scale));
  color: #64748b;
  white-space: nowrap;
}

.diag-val-row {
  display: flex;
  align-items: baseline;
  gap: 2px;
  white-space: nowrap;
}

.diag-kpi-val {
  font-size: calc(14px * var(--popup-scale));
  font-weight: 700;
  line-height: 1.2;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.diag-kpi-val.is-rank {
  color: #0369a1;
}

.diag-kpi-val.is-alert {
  color: #b45309;
  font-size: calc(12.5px * var(--popup-scale));
}

.diag-kpi-unit {
  font-size: calc(10px * var(--popup-scale));
  color: #64748b;
  white-space: nowrap;
}

.diag-kpi-sub {
  font-size: calc(10px * var(--popup-scale));
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.diag-retry-link {
  padding: 0;
  border: none;
  background: transparent;
  color: #b91c1c;
  font-size: calc(10px * var(--popup-scale));
  text-align: left;
  text-decoration: underline;
  cursor: pointer;
}

.benchmark-block {
  margin-top: calc(8px * var(--popup-scale));
  flex-shrink: 0;
}

.benchmark-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: calc(5px * var(--popup-scale));
}

.benchmark-label {
  font-size: calc(10.5px * var(--popup-scale));
  color: #64748b;
}

.benchmark-delta {
  font-size: calc(10.5px * var(--popup-scale));
  font-weight: 600;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.benchmark-delta.is-positive {
  color: #0f766e;
}

.benchmark-track {
  position: relative;
  height: 7px;
  border-radius: 999px;
  background: #e2e8f0;
  overflow: visible;
}

.benchmark-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #0ea5e9 0%, #0f766e 100%);
  transition: width 0.2s ease;
}

.benchmark-mean-pin {
  position: absolute;
  top: -2px;
  bottom: -2px;
  width: 2px;
  transform: translateX(-50%);
  border-radius: 1px;
  background: #f59e0b;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.9);
}

.benchmark-pending {
  margin: 0;
  font-size: calc(10.5px * var(--popup-scale));
  color: #64748b;
}

.benchmark-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 6px;
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #b91c1c;
  font-size: 10.5px;
}

.detail-retry-btn {
  flex-shrink: 0;
  padding: 2px 7px;
  border: 1px solid #fca5a5;
  border-radius: 4px;
  background: #ffffff;
  color: #b91c1c;
  font-size: 11px;
  cursor: pointer;
}

.popup-resize-handle {
  position: absolute;
  right: 2px;
  bottom: 2px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  color: #94a3b8;
  cursor: nwse-resize;
  touch-action: none;
}

.popup-resize-handle:hover {
  color: #0f3548;
}

.resize-icon {
  width: 11px;
  height: 11px;
}
</style>
