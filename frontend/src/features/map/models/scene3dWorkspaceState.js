// 3D 单站近景迟滞防抖状态机与左栏自动收起保护（纯函数，无 Vue 依赖便于单测与多模块复用）

export const CITY_3D_MAX_ZOOM = 22.6
export const STATION_3D_FOCUS_ENTER_ZOOM = 17.0
export const STATION_3D_FOCUS_EXIT_ZOOM = 15.8

/**
 * 判断 3D 视角是否处于「单站近景工作台」态：
 * - 非 3D 或无聚焦站点：必为 false；
 * - zoom >= 17.0：进入单站近景（true）；
 * - zoom <= 15.8：退出单站近景恢复全区（false）；
 * - (15.8, 17.0) 迟滞带内保持上一状态，防止滚轮临界缩放抖动。
 */
export function resolve3DStationFocusView({
  is3DMode = false,
  zoom = null,
  hasFocusedStation = false,
  prevFocusView = false,
} = {}) {
  if (!is3DMode || !hasFocusedStation) return false
  if (typeof zoom !== 'number' || !Number.isFinite(zoom)) return Boolean(prevFocusView)
  if (zoom >= STATION_3D_FOCUS_ENTER_ZOOM) return true
  if (zoom <= STATION_3D_FOCUS_EXIT_ZOOM) return false
  return Boolean(prevFocusView)
}

/**
 * 计算左岛自动收起态与「用户手动展开一次锁定」保护：
 * - 退出 3D 或拉远退出单站近景：自动恢复展开并清除手动锁定；
 * - 切至另一座站：清除上一站的手动锁定并重新进入单站自动收起；
 * - 同站近景内若用户点开过左栏：保持展开直到换站或拉远 <= 15.8z。
 */
export function resolve3DLeftIslandState({
  is3DMode = false,
  isStationFocusView = false,
  focusedStationId = '',
  prevStationId = '',
  userPinnedLeftInStation = false,
} = {}) {
  if (!is3DMode || !isStationFocusView) {
    return {
      autoCollapsed: false,
      nextPinned: false,
      nextStationId: '',
    }
  }
  const currentId = String(focusedStationId || '')
  const previousId = String(prevStationId || '')
  const switchedStation = Boolean(currentId && previousId && currentId !== previousId)
  const nextPinned = switchedStation ? false : Boolean(userPinnedLeftInStation)
  return {
    autoCollapsed: !nextPinned,
    nextPinned,
    nextStationId: currentId,
  }
}
