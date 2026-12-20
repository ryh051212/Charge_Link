// 仅协同台和「查看更多」中的外业人员页签订阅事件。
export function shouldConnectCollabSse(authUser, activeTab, staffReviewActive = false) {
  return Boolean(authUser && (activeTab === 'inbox' || staffReviewActive))
}
