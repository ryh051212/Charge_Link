import { onScopeDispose, ref } from 'vue'

// 抽屉内指标卡共用的延迟定位浮层提示：
// - 默认在触发元素左侧弹出并限制在可视窗口安全范围内；
// - 支持 Escape 键即时关闭、手动 hide（切格/关闭抽屉时调用）以及作用域销毁时自动清理定时器和事件监听。
export function useFloatingTooltip({
  width = 240,
  delayMs = 260,
  gap = 10,
  topMin = 64,
  bottomReserve = 100,
} = {}) {
  const activeKey = ref('')
  const tipText = ref('')
  const tipStyle = ref({})
  let timer = null
  let keydownBound = false

  function onKeydown(event) {
    if (event.key === 'Escape') hideTip()
  }

  function bindKeydown() {
    if (keydownBound || typeof document === 'undefined') return
    document.addEventListener('keydown', onKeydown, true)
    keydownBound = true
  }

  function unbindKeydown() {
    if (!keydownBound || typeof document === 'undefined') return
    document.removeEventListener('keydown', onKeydown, true)
    keydownBound = false
  }

  function showTip(key, event, resolveText) {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const target = event?.currentTarget
    if (!target || !key) return
    timer = setTimeout(() => {
      timer = null
      const text = typeof resolveText === 'function' ? resolveText(key) : String(resolveText ?? '')
      if (!text) return
      const rect = target.getBoundingClientRect()
      const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800
      const left = Math.max(12, rect.left - width - gap)
      const top = Math.max(topMin, Math.min(viewportHeight - bottomReserve, rect.top))
      activeKey.value = key
      tipText.value = text
      tipStyle.value = { left: `${left}px`, top: `${top}px` }
      bindKeydown()
    }, delayMs)
  }

  function hideTip() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    activeKey.value = ''
    tipText.value = ''
    unbindKeydown()
  }

  onScopeDispose(hideTip)

  return {
    activeKey,
    tipText,
    tipStyle,
    showTip,
    hideTip,
  }
}
