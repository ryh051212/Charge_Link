import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fetchUnreadErrorReportCount, openErrorReportEventStream } from '../../features/auth/api/errorReportsApi.js'

export function useTopNavCollabStream({
  reportsActive, unreadPollingActive, authUser, isInboxTab, roster,
  onSseStatusChange, onLiveEvent, onSessionExpired, onAuthCleared,
}) {
  const sseConnected = ref(false)
  let reportPollTimer = null
  let reportPollController = null
  let reportPollFailureStreak = 0
  let closeReportStream = null
  let reportGeneration = 0

  function scheduleNextReportPoll() {
    if (reportPollTimer !== null) {
      window.clearTimeout(reportPollTimer)
      reportPollTimer = null
    }
    if (!unreadPollingActive.value) return
    // 连续失败时按 8s → 16s → 32s → 60s 退避，避免 503/断网刷屏
    const delayMs = Math.min(60000, 8000 * (2 ** Math.min(reportPollFailureStreak, 3)))
    reportPollTimer = window.setTimeout(() => {
      reportPollTimer = null
      if (!sseConnected.value) {
        void pollUnreadErrorReports()
      } else {
        scheduleNextReportPoll()
      }
    }, delayMs)
  }

  async function pollUnreadErrorReports() {
    if (!unreadPollingActive.value) return
    if (document.hidden) {
      scheduleNextReportPoll()
      return
    }
    reportPollController?.abort()
    const controller = new AbortController()
    reportPollController = controller
    try {
      await fetchUnreadErrorReportCount({ signal: controller.signal })
      if (controller.signal.aborted) return
      reportPollFailureStreak = 0
      scheduleNextReportPoll()
    } catch (err) {
      if (controller.signal.aborted) return
      if (err?.status === 401) {
        stopReportStream()
        stopReportPolling()
        onSessionExpired()
        return
      }
      reportPollFailureStreak += 1
      scheduleNextReportPoll()
    }
  }

  function startReportStream() {
    const generation = reportGeneration
    const isCurrent = () => generation === reportGeneration && reportsActive.value
    let reconnecting = false
    closeReportStream = openErrorReportEventStream({
      onOpen: () => {
        if (!isCurrent()) return
        // 首次打开由外业页签或协同台拉名单；断线重连后补齐遗漏的注册。
        if (reconnecting) void roster.refresh()
        reconnecting = false
        sseConnected.value = true
        onSseStatusChange(true)
        reportPollFailureStreak = 0
      },
      onError: () => {
        if (!isCurrent()) return
        reconnecting = true
        sseConnected.value = false
        onSseStatusChange(false)
      },
      onEvent: (name, payload, eventId) => {
        if (!isCurrent()) return
        if (!isInboxTab.value && !name.startsWith('staff.')) return
        onLiveEvent({ name, payload, eventId })
      },
    })
  }

  function stopReportPolling() {
    if (reportPollTimer !== null) {
      window.clearTimeout(reportPollTimer)
      reportPollTimer = null
    }
    reportPollController?.abort()
    reportPollController = null
    reportPollFailureStreak = 0
  }

  function stopReportStream() {
    reportGeneration++
    closeReportStream?.()
    closeReportStream = null
    sseConnected.value = false
    onSseStatusChange(false)
  }

  function handleVisibilityChange() {
    if (!document.hidden && unreadPollingActive.value) {
      reportPollFailureStreak = 0
      void pollUnreadErrorReports()
    }
  }

  watch([reportsActive, () => authUser.value?.username], ([active]) => {
    stopReportStream()
    if (!authUser.value) onAuthCleared()
    if (active) startReportStream()
  }, { immediate: true })

  // 外业页签跨页保持打开时，SSE 可复用，但离开协同台必须立即取消未读请求。
  watch([unreadPollingActive, () => authUser.value?.username], ([active]) => {
    stopReportPolling()
    if (active) void pollUnreadErrorReports()
  }, { immediate: true })

  onMounted(() => document.addEventListener('visibilitychange', handleVisibilityChange))
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    stopReportStream()
    stopReportPolling()
  })
}
