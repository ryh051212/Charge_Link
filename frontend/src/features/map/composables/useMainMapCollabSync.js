import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { openErrorReportEventStream } from '../../auth/api/errorReportsApi.js'
import { getStationLockedBays } from '../../service/models/mobileCollabHelpers.js'
import {
  buildMainMapOperationalImpact,
  buildVirtualCollabScenario,
  mergeCollabOverlayPayload,
} from '../models/mainMapCollab.js'

const EMPTY_OVERLAY = { openFaultReports: [], activeDispatch: null, bayLocks: [], fieldSurveys: [] }

/**
 * 主地图（新增选址 / 需求分析 / 服务分析）轻量化协同同步层：
 * 1. 懒加载 useMobileCollabState，避免把运维工作台重型逻辑打入首屏主包；
 * 2. 仅在非 inbox 页签且已登录时建连桌面 SSE，与 inbox 页签的 TopNavBar SSE 互斥不重复；
 * 3. 提供与后端完全隔离的「虚拟上报」预览开关，方便在主地图直接核对各类上报视觉与影响。
 */
export function useMainMapCollabSync({
  authUser,
  opsActive,
  regionEpoch,
  serviceMapContext,
  reliability,
  onOpenStaffReview,
}) {
  const collabRef = shallowRef(null)
  const virtualPayload = shallowRef(null)
  const virtualSeq = ref(0)
  let loadPromise = null
  let loadEpoch = 0
  let closeStream = null
  let disposed = false

  const activeOnMainMap = computed(() => Boolean(authUser.value && !opsActive.value))
  const virtualCollabActive = computed(() => Boolean(virtualPayload.value))

  async function ensureCollabLoaded() {
    if (collabRef.value) return collabRef.value
    if (loadPromise) return loadPromise
    const currentEpoch = loadEpoch
    loadPromise = import('../../service/composables/useMobileCollabState.js')
      .then(({ useMobileCollabState }) => {
        if (disposed || !authUser.value || currentEpoch !== loadEpoch) return null
        const instance = useMobileCollabState(onOpenStaffReview)
        collabRef.value = instance
        return instance
      })
      .finally(() => {
        loadPromise = null
      })
    return loadPromise
  }

  function stopStream() {
    closeStream?.()
    closeStream = null
  }

  function startStream() {
    stopStream()
    if (!activeOnMainMap.value || disposed) return
    let reconnecting = false
    closeStream = openErrorReportEventStream({
      onOpen: () => {
        if (!activeOnMainMap.value || disposed) return
        if (reconnecting) {
          void collabRef.value?.refreshCollabState()
          reliability?.refresh?.()
        }
        reconnecting = false
      },
      onError: () => {
        if (!activeOnMainMap.value || disposed) return
        reconnecting = true
      },
      onEvent: (name, payload, eventId) => {
        if (!activeOnMainMap.value || disposed || !name) return
        if (name.startsWith('fault.')) reliability?.refresh?.()
        collabRef.value?.applyLiveCollabEvent({ name, payload, eventId })
      },
    })
  }

  async function syncFromBackend() {
    if (!activeOnMainMap.value || disposed) return
    const instance = await ensureCollabLoaded()
    if (!instance || !activeOnMainMap.value || disposed) return
    await instance.refreshCollabState()
  }

  watch([activeOnMainMap, () => authUser.value?.username, regionEpoch], ([active], prev = []) => {
    const [prevActive, prevUser, prevEpoch] = prev
    const userChanged = authUser.value?.username !== prevUser
    const regionChanged = regionEpoch.value !== prevEpoch
    if (userChanged || regionChanged || !authUser.value) {
      loadEpoch += 1
      virtualPayload.value = null
      collabRef.value?.clearCollabState()
    }
    stopStream()
    if (!active) return
    // 从 inbox 切回主地图或首次进入主地图时补拉一次真实快照，并挂载实时 SSE。
    if (!prevActive || userChanged || regionChanged || !collabRef.value) {
      void syncFromBackend()
    }
    startStream()
  }, { immediate: true })

  const realOverlayPayload = computed(() => {
    const instance = collabRef.value
    if (!instance) return EMPTY_OVERLAY
    return {
      openFaultReports: instance.openFaultReports.value || [],
      activeDispatch: instance.activeDispatch.value || null,
      bayLocks: instance.bayLocks.value || [],
      fieldSurveys: instance.fieldSurveys.value || [],
    }
  })

  const collabMapOverlayPayload = computed(() => (
    mergeCollabOverlayPayload(realOverlayPayload.value, virtualPayload.value)
  ))

  const operationalImpact = computed(() => {
    const stations = serviceMapContext.value?.stations || []
    if (!stations.length) return null
    const reports = collabMapOverlayPayload.value.openFaultReports
    const scores = reliability?.scores?.value || {}
    const hasSealed = reports.some(r => r && r.bay_sealed === true && r.status !== 'resolved' && String(r.dispatch_stage || '').toUpperCase() !== 'RESOLVED')
    const hasLongTerm = Object.values(scores).some(s => s && s.longFactor < 1)
    if (!hasSealed && !hasLongTerm) return null
    return buildMainMapOperationalImpact({
      stations,
      openFaultReports: reports,
      scores,
      voronoiPayload: serviceMapContext.value?.voronoiPayload || null,
      historyStatus: reliability?.status?.value || 'ready',
    })
  })

  function triggerVirtualCollabScenario() {
    const stations = serviceMapContext.value?.stations || []
    if (!stations.length) return false
    virtualSeq.value += 1
    virtualPayload.value = buildVirtualCollabScenario(stations, virtualSeq.value)
    return true
  }

  function clearVirtualCollabScenario() {
    virtualPayload.value = null
  }

  function getLockedBays(station) {
    if (!station) return []
    return getStationLockedBays(station, collabMapOverlayPayload.value.openFaultReports)
  }

  onBeforeUnmount(() => {
    disposed = true
    loadEpoch += 1
    stopStream()
    virtualPayload.value = null
    collabRef.value?.clearCollabState()
  })

  return {
    collabMapOverlayPayload,
    operationalImpact,
    virtualCollabActive,
    triggerVirtualCollabScenario,
    clearVirtualCollabScenario,
    getLockedBays,
    syncFromBackend,
  }
}
