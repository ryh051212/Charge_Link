import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { fetchLiveTrafficStatus } from '../../map/api/mapData.js'
import { resolveRoadTrafficScenario } from '../models/serviceNav.js'
import {
  applyLiveTrafficToRoadAnnotations,
  computeLiveTrafficFactor,
  formatLiveTrafficSummary,
  resolveBeijingTimeSnapshot,
} from '../models/liveClock.js'

export function useLiveTraffic({ authState, activeRegionId, regionRevision, serviceMapContext, dayType, timePeriod }) {
  // 北京时间仅用于路况系数，不覆盖手动选择的日型和时段。
  const liveClockSnapshot = ref(resolveBeijingTimeSnapshot())
  const liveTrafficVisible = ref(false)
  const liveTrafficData = ref(null)

  const liveTrafficFactorInfo = computed(() => computeLiveTrafficFactor({
    enabled: liveTrafficVisible.value,
    trafficPayload: liveTrafficData.value,
    beijingSnapshot: liveClockSnapshot.value,
  }))
  const liveTrafficFactor = computed(() => liveTrafficFactorInfo.value.factor)
  const liveTrafficSummary = computed(() => formatLiveTrafficSummary(liveTrafficData.value, liveTrafficFactorInfo.value))

  const effectiveStationRoadAnnotations = computed(() => applyLiveTrafficToRoadAnnotations(
    serviceMapContext.value.stationRoadAnnotations,
    liveTrafficFactor.value,
    { dayType: dayType.value, timePeriod: timePeriod.value },
  ))

  // 服务监控派生情景：开启实时路况时实时反映高德拥堵态势系数，关闭时沿用分时段情景标签
  const currentRoadScenario = computed(() => {
    if (liveTrafficVisible.value) {
      const toneMap = { ok: 'smooth', warn: 'slow', danger: 'congested' }
      return {
        label: liveTrafficFactorInfo.value.label || '实时路况',
        tone: toneMap[liveTrafficFactorInfo.value.tone] || 'slow',
        note: liveTrafficSummary.value,
      }
    }
    return resolveRoadTrafficScenario(dayType.value, timePeriod.value)
  })

  let liveTrafficTimer = null
  let liveTrafficController = null

  function stopLiveTrafficRefresh() {
    if (liveTrafficTimer !== null) {
      window.clearInterval(liveTrafficTimer)
      liveTrafficTimer = null
    }
    liveTrafficController?.abort()
    liveTrafficController = null
  }

  async function refreshLiveTrafficData({ force = false } = {}) {
    liveTrafficController?.abort()
    const controller = new AbortController()
    liveTrafficController = controller
    const targetRegion = activeRegionId.value
    try {
      const payload = await fetchLiveTrafficStatus({
        region: targetRegion,
        force,
        signal: controller.signal,
      })
      if (controller.signal.aborted || targetRegion !== activeRegionId.value) return
      liveTrafficData.value = payload
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError' || targetRegion !== activeRegionId.value) return
      liveTrafficData.value = { ok: false, configured: false }
    } finally {
      if (liveTrafficController === controller) liveTrafficController = null
    }
  }

  function toggleLiveTraffic() {
    liveTrafficVisible.value = !liveTrafficVisible.value
  }

  // 退出时暂停轮询，重新登录后按原开关恢复。切区时同步废弃上一地区的请求。
  watch([liveTrafficVisible, authState, activeRegionId, regionRevision], ([visible, state]) => {
    stopLiveTrafficRefresh()
    liveTrafficData.value = null
    if (!visible || state !== 'authenticated') return
    function refresh() {
      liveClockSnapshot.value = resolveBeijingTimeSnapshot()
      void refreshLiveTrafficData()
    }
    refresh()
    liveTrafficTimer = window.setInterval(refresh, 180000)
  }, { flush: 'sync' })

  onBeforeUnmount(stopLiveTrafficRefresh)

  return {
    liveTrafficVisible, liveTrafficFactorInfo, liveTrafficFactor, liveTrafficSummary,
    currentRoadScenario, effectiveStationRoadAnnotations, toggleLiveTraffic,
  }
}
