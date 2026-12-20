import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { fetchReliabilityHistory } from '../../auth/api/errorReportsApi.js'
import { scoreNetwork } from '../models/stationReliability.js'

export function useStationReliability(stations, user, regionEpoch, lastSyncedAt) {
  const reports = shallowRef([])
  const status = ref('loading')
  const now = ref(Date.now())
  const scores = computed(() => scoreNetwork(stations.value, reports.value, now.value))
  const revision = ref(0)
  const timer = setInterval(() => { revision.value++ }, 5 * 60 * 1000)
  onScopeDispose(() => clearInterval(timer))

  // 全量刷新和 SSE 都需包含已结单的历史，账号或区域变更时清空上一次快照。
  watch([() => user.value?.username, regionEpoch, lastSyncedAt, revision], async (
    [username, epoch], [previousUser, previousEpoch], onCleanup,
  ) => {
    if (!username || username !== previousUser || epoch !== previousEpoch) {
      reports.value = []
      status.value = 'loading'
    }
    if (!username) return
    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => controller.abort())
    try {
      const rows = await fetchReliabilityHistory({ signal })
      if (signal.aborted) return
      reports.value = rows
      status.value = 'ready'
    } catch {
      if (signal.aborted) return
      status.value = 'error'
      reports.value = []
    }
    now.value = Date.now()
  }, { immediate: true })
  function refresh() {
    revision.value++
  }
  return { scores, status, now, reports, stations, refresh }
}
