import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { computeCardResponsiveScale } from '../models/serviceMonitoringSummary.js'

// 卡片拖拉调节大小与内容自适应缩放组合式函数：
// 1. 初始默认状态下保持 --card-scale: 1（由响应式 CSS 负责默认桌面适配，避免 ResizeObserver 自激循环）；
// 2. 用户按住右下角手柄拖拉调节宽高时，基于拖拽前测量的基准尺寸计算 --card-scale，驱动内部字号、圆环、枪位格等比放大或缩小；
// 3. 双击手柄一键恢复默认宽高与 --card-scale: 1；卸载时自动清理全局 pointer 事件监听。

function clamp(value, min, max) {
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

export function useResizableCard({
  cardRef,
  baseWidth = 348,
  baseHeight = 190,
  baseScale = 1,
  minWidth = 260,
  maxWidth = 560,
  minHeight = 108,
  maxHeight = 460,
  allowWidthResize = false,
  onResizeWidth = null,
  invertY = false,
} = {}) {
  const customWidth = ref(null)
  const customHeight = ref(null)
  const baselineSize = ref({ width: baseWidth, height: baseHeight })
  const isResizing = ref(false)

  let activePointerCleanup = null
  let resetRafId = null

  function captureBaselineIfDefault() {
    resetRafId = null
    const el = cardRef?.value
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0 && customWidth.value == null && customHeight.value == null) {
      baselineSize.value = {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }
    }
  }

  const cardScale = computed(() => {
    if (customWidth.value == null && customHeight.value == null) {
      return baseScale
    }
    const deltaScale = computeCardResponsiveScale({
      width: customWidth.value ?? baselineSize.value.width,
      height: customHeight.value ?? baselineSize.value.height,
      baseWidth: baselineSize.value.width || baseWidth,
      baseHeight: baselineSize.value.height || baseHeight,
    })
    return Number(clamp(baseScale * deltaScale, 0.78, 1.48).toFixed(3))
  })

  const resizableStyle = computed(() => {
    const style = {
      '--card-scale': String(cardScale.value),
    }
    if (customHeight.value != null) {
      style.height = `${customHeight.value}px`
      style.flex = '0 0 auto'
    }
    if (allowWidthResize && typeof onResizeWidth !== 'function' && customWidth.value != null) {
      style.width = `${customWidth.value}px`
    }
    return style
  })

  function startResize(event) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()

    activePointerCleanup?.()
    captureBaselineIfDefault()
    isResizing.value = true

    const el = cardRef?.value
    const rect = el ? el.getBoundingClientRect() : null
    const startX = event.clientX
    const startY = event.clientY
    const startW = customWidth.value ?? (rect?.width ? Math.round(rect.width) : baselineSize.value.width)
    const startH = customHeight.value ?? (rect?.height ? Math.round(rect.height) : baselineSize.value.height)
    const prevUserSelect = typeof document !== 'undefined' ? document.body.style.userSelect : ''
    if (typeof document !== 'undefined') {
      document.body.style.userSelect = 'none'
    }

    function handlePointerMove(moveEvent) {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800
      const safeMaxH = Math.min(maxHeight, Math.max(minHeight, vh - 120))
      const safeMaxW = Math.min(maxWidth, Math.max(minWidth, vw - 160))

      const rawDeltaY = moveEvent.clientY - startY
      const deltaY = invertY ? -rawDeltaY : rawDeltaY
      const nextH = Math.round(clamp(startH + deltaY, minHeight, safeMaxH))
      customHeight.value = nextH

      const deltaX = moveEvent.clientX - startX
      if (typeof onResizeWidth === 'function') {
        const nextW = Math.round(clamp(startW + deltaX, minWidth, safeMaxW))
        customWidth.value = nextW
        onResizeWidth(nextW)
      } else if (allowWidthResize) {
        const nextW = Math.round(clamp(startW + deltaX, minWidth, safeMaxW))
        customWidth.value = nextW
      }
    }

    function stopResize() {
      isResizing.value = false
      if (typeof document !== 'undefined') {
        document.body.style.userSelect = prevUserSelect
      }
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', stopResize)
      window.removeEventListener('pointercancel', stopResize)
      window.removeEventListener('blur', stopResize)
      activePointerCleanup = null
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', stopResize)
    window.addEventListener('pointercancel', stopResize)
    window.addEventListener('blur', stopResize)
    activePointerCleanup = stopResize
  }

  function resetSize() {
    customHeight.value = null
    customWidth.value = null
    if (typeof onResizeWidth === 'function') {
      onResizeWidth(null)
    }
    if (resetRafId !== null) {
      cancelAnimationFrame(resetRafId)
    }
    resetRafId = requestAnimationFrame(captureBaselineIfDefault)
  }

  onMounted(() => {
    captureBaselineIfDefault()
  })

  onBeforeUnmount(() => {
    activePointerCleanup?.()
    activePointerCleanup = null
    if (resetRafId !== null) {
      cancelAnimationFrame(resetRafId)
      resetRafId = null
    }
  })

  return {
    cardScale,
    customWidth,
    customHeight,
    isResizing,
    resizableStyle,
    startResize,
    resetSize,
  }
}
