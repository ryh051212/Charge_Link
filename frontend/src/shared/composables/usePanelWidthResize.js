import { computed, onScopeDispose, ref } from 'vue'

// 侧边悬浮岛与详情抽屉共用的单边拖拽调宽组合式函数：
// - edge='right' 表示右侧手柄向右拉增宽（左岛）；edge='left' 表示左侧手柄向左拉增宽（右抽屉）；
// - 监听 pointerup / pointercancel / window blur 避免拖出窗口卡在拖拽态，并在作用域销毁时自动解绑。
export function usePanelWidthResize({
  defaultWidth = 336,
  minWidth = 304,
  maxWidth = 448,
  edge = 'left',
  disabled = null,
} = {}) {
  const customWidth = ref(null)
  const isResizing = ref(false)
  let activeCleanup = null

  const panelStyle = computed(() => (
    customWidth.value != null ? { width: `${customWidth.value}px` } : undefined
  ))

  function cleanup() {
    activeCleanup?.()
    activeCleanup = null
  }

  function startWidthResize(event) {
    if (!event || event.button !== 0) return
    if (typeof disabled === 'function' && disabled()) return
    if (disabled && typeof disabled === 'object' && 'value' in disabled && disabled.value) return

    event.preventDefault()
    cleanup()
    isResizing.value = true

    const startX = event.clientX
    const startW = customWidth.value ?? defaultWidth
    const sign = edge === 'right' ? 1 : -1

    function onMove(moveEvent) {
      const delta = (moveEvent.clientX - startX) * sign
      const nextW = Math.round(Math.max(minWidth, Math.min(maxWidth, startW + delta)))
      customWidth.value = nextW
    }

    function onStop() {
      isResizing.value = false
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onStop)
      window.removeEventListener('pointercancel', onStop)
      window.removeEventListener('blur', onStop)
      activeCleanup = null
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onStop)
    window.addEventListener('pointercancel', onStop)
    window.addEventListener('blur', onStop)
    activeCleanup = onStop
  }

  function resetWidth() {
    customWidth.value = null
  }

  onScopeDispose(cleanup)

  return {
    customWidth,
    isResizing,
    panelStyle,
    startWidthResize,
    resetWidth,
  }
}
