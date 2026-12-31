import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { fetchReliabilityHistory } from '../../auth/api/errorReportsApi.js'
import { scoreNetwork } from '../models/stationReliability.js'
import {
  mergeLongReliabilityFactors,
  parseStaticReliabilityCsv,
} from '../../sites/models/staticStationReliability.js'

// 静态标定统一持久化键；无 localStorage 或读写受限时安全降级为内存态。
const MANUAL_STORAGE_KEY = 'chargelink:static-reliability:v1'

function getLocalStorage() {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function normalizeManualEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  if (entry.score === '' || entry.score === null || entry.score === undefined) return null
  const score = Number(entry.score)
  if (!Number.isFinite(score) || score < 0 || score > 100) return null
  return {
    score,
    note: typeof entry.note === 'string' ? entry.note : '',
    source: entry.source === 'csv' ? 'csv' : 'manual',
  }
}

function loadManualStations() {
  const storage = getLocalStorage()
  if (!storage) return {}
  try {
    const raw = storage.getItem(MANUAL_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const loaded = {}
    for (const [id, entry] of Object.entries(parsed)) {
      const normalized = normalizeManualEntry(entry)
      if (normalized) loaded[String(id)] = normalized
    }
    return loaded
  } catch {
    // 损坏的本地数据不阻塞标定功能，按空标定启动。
    return {}
  }
}

function persistManualStations(map) {
  const storage = getLocalStorage()
  if (!storage) return
  try {
    storage.setItem(MANUAL_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // 持久化失败时保留当前内存标定。
  }
}

export function useStationReliability(stations, user, regionEpoch, lastSyncedAt) {
  const reports = shallowRef([])
  const status = ref('loading')
  const now = ref(Date.now())
  const scores = computed(() => scoreNetwork(stations.value, reports.value, now.value))
  const manualById = ref(loadManualStations())
  // 实时历史与人工/CSV 静态标定双轨合并；读取失败时仍只依赖 manualById 工作。
  const longReliabilityFactors = computed(() => mergeLongReliabilityFactors(scores.value, manualById.value))
  const revision = ref(0)
  const timer = setInterval(() => { revision.value++ }, 5 * 60 * 1000)
  onScopeDispose(() => clearInterval(timer))

  // 全量刷新和 SSE 都需包含已结单的历史，账号或区域变更时清空上一次快照。
  watch([() => user?.value?.username, () => regionEpoch?.value, () => lastSyncedAt?.value, revision], async (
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

  function commitManualStations(nextMap) {
    manualById.value = nextMap
    persistManualStations(nextMap)
  }

  function setManualStation(stationId, { score, note = '', source = 'manual' } = {}) {
    const id = String(stationId ?? '').trim()
    if (!id) return false
    if (score === '' || score === null || score === undefined) return false
    const numericScore = Number(score)
    if (!Number.isFinite(numericScore) || numericScore < 0 || numericScore > 100) return false
    commitManualStations({
      ...manualById.value,
      [id]: {
        score: numericScore,
        note: String(note ?? '').trim(),
        source: source === 'csv' ? 'csv' : 'manual',
      },
    })
    return true
  }

  function removeManualStation(stationId) {
    const id = String(stationId ?? '')
    if (!id || !Object.prototype.hasOwnProperty.call(manualById.value, id)) return
    const nextMap = { ...manualById.value }
    delete nextMap[id]
    commitManualStations(nextMap)
  }

  function importManualCsv(csvText) {
    const parsed = parseStaticReliabilityCsv(csvText, stations.value || [])
    if (parsed.matched.length > 0) {
      const nextMap = { ...manualById.value }
      for (const row of parsed.matched) {
        nextMap[row.stationId] = { score: row.score, note: row.note, source: 'csv' }
      }
      commitManualStations(nextMap)
    }
    return { matched: parsed.matched, unmatched: parsed.unmatched }
  }

  function clearManualStations() {
    commitManualStations({})
  }

  function refresh() {
    revision.value++
  }
  return {
    scores,
    status,
    now,
    reports,
    stations,
    refresh,
    manualById,
    longReliabilityFactors,
    setManualStation,
    removeManualStation,
    importManualCsv,
    clearManualStations,
  }
}
