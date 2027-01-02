import { computed, ref } from 'vue'
import {
  parseRetrofitReviewList,
  removeRetrofitReviewItem,
  RETROFIT_REVIEW_STORAGE_KEY,
  toggleRetrofitReviewItem,
} from '../models/inboxWorkflowModel.js'

// 跨模块轻量共享状态：运维协同台 ↔ 新增选址「改造 / 扩容复核名单」
// 使用模块级响应式 ref + localStorage 持久化，不引入新后端表结构。

function readInitialList() {
  if (typeof window === 'undefined' || !window.localStorage) return []
  try {
    return parseRetrofitReviewList(window.localStorage.getItem(RETROFIT_REVIEW_STORAGE_KEY))
  } catch {
    return []
  }
}

function persistList(list) {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(RETROFIT_REVIEW_STORAGE_KEY, JSON.stringify(list))
  } catch {
    // 浏览器隐私模式或配额受限时保持内存态生效，不中断主流程
  }
}

const sharedReviewList = ref(readInitialList())

export function useRetrofitReviewList() {
  const reviewIdSet = computed(() => new Set(sharedReviewList.value.map(item => item.stationId)))

  function isInReview(stationId) {
    const sid = String(stationId || '').trim()
    return sid ? reviewIdSet.value.has(sid) : false
  }

  function toggleReview(entry) {
    const res = toggleRetrofitReviewItem(sharedReviewList.value, entry)
    sharedReviewList.value = res.list
    persistList(res.list)
    return res.added
  }

  function removeReview(stationId) {
    const next = removeRetrofitReviewItem(sharedReviewList.value, stationId)
    sharedReviewList.value = next
    persistList(next)
  }

  function clearReviewList() {
    sharedReviewList.value = []
    persistList([])
  }

  return {
    reviewList: sharedReviewList,
    reviewIdSet,
    isInReview,
    toggleReview,
    removeReview,
    clearReviewList,
  }
}
