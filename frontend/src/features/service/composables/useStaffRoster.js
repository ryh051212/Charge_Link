import { computed, reactive, ref } from 'vue'
import { fetchCollabStaff, updateCollabStaff } from '../../auth/api/errorReportsApi.js'

export const STAFF_ROLE = { ops: '运维', survey: '勘探' }
export const STAFF_STATUS = { pending: '待确认', active: '已启用', disabled: '已停用', rejected: '已驳回' }

// 以人员 ID 合并快照、审批响应和 SSE，避免迟到的注册事件覆盖审批结果。
function mergePerson(list, person) {
  if (!person?.staff_id) return
  const index = list.findIndex(item => item.staff_id === person.staff_id)
  if (index < 0) {
    list.unshift(person)
    return
  }
  if (list[index].updated_at && person.updated_at && list[index].updated_at > person.updated_at) return
  list[index] = person
}

export function useStaffRoster(openStaffReview) {
  const staffList = ref([])
  const staffLoading = ref(false)
  const staffError = ref('')
  const reviewingId = ref('')
  let snapshot = null
  let reviewRequest = null

  function applyStaff(person) {
    mergePerson(staffList.value, person)
    if (snapshot) mergePerson(snapshot.changes, person)
  }

  async function refresh() {
    snapshot?.controller.abort()
    const request = { controller: new AbortController(), changes: [] }
    snapshot = request
    staffLoading.value = true
    staffError.value = ''
    try {
      const result = await fetchCollabStaff({ signal: request.controller.signal })
      if (snapshot !== request) return
      if (!Array.isArray(result?.items)) throw new Error('未收到有效的人员名单')
      for (const person of request.changes) mergePerson(result.items, person)
      staffList.value = result.items
    } catch (err) {
      if (snapshot === request) staffError.value = err.message || '人员加载失败'
    } finally {
      if (snapshot === request) {
        snapshot = null
        staffLoading.value = false
      }
    }
  }

  async function review(staffId, status, reviewNote) {
    if (reviewRequest) return
    const controller = new AbortController()
    reviewRequest = controller
    reviewingId.value = staffId
    try {
      const result = await updateCollabStaff(staffId, { status, review_note: reviewNote }, { signal: controller.signal })
      if (reviewRequest !== controller) return
      if (result?.staff?.staff_id !== staffId) throw new Error('未收到有效的审核结果')
      applyStaff(result.staff)
    } catch (err) {
      if (reviewRequest !== controller) return
      if (err.status === 422 || err.status === 404) void refresh()
      throw err
    } finally {
      if (reviewRequest === controller) {
        reviewRequest = null
        reviewingId.value = ''
      }
    }
  }

  function clear() {
    snapshot?.controller.abort()
    reviewRequest?.abort()
    snapshot = null
    reviewRequest = null
    staffLoading.value = false
    staffError.value = ''
    reviewingId.value = ''
    staffList.value = []
  }

  function activeStaff(role) {
    if (staffError.value) return []
    return staffList.value.filter(p => p.status === 'active' && p.role === role && p.staff_id?.trim())
  }

  return reactive({
    staffList, staffLoading, staffError, reviewingId,
    pendingStaffCount: computed(() => staffList.value.filter(p => p.status === 'pending').length),
    activeOpsStaff: computed(() => activeStaff('ops')),
    activeSurveyStaff: computed(() => activeStaff('survey')),
    applyStaff, refresh, review, clear, openStaffReview,
  })
}
