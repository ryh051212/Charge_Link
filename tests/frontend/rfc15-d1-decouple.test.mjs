import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { shouldConnectCollabSse } from '../../frontend/src/shared/layout/collabSsePolicy.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const readSource = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')

const railSource = readSource('frontend/src/features/sites/components/SiteLeftToolRail.vue')
const appSource = readSource('frontend/src/App.vue')
const topNavSource = readSource('frontend/src/shared/layout/TopNavBar.vue')
const carrowSource = readSource('frontend/src/features/auth/components/UserProfileCarrowModal.vue')
const staffPanelSource = readSource('frontend/src/features/auth/components/StaffReviewPanel.vue')

test('SiteLeftToolRail 不再提供常驻站点回传入口与红点徽标', () => {
  assert.doesNotMatch(railSource, /站点回传/)
  assert.doesNotMatch(railSource, /stationInboxAlertCount/)
  assert.doesNotMatch(railSource, /is-inbox-alert/)
  assert.doesNotMatch(railSource, /handleSelectAnalysisTab\('inbox'\)/)
  assert.doesNotMatch(railSource, /activeTab === 'inbox'/)
  // 下半区仅保留需求分析与服务分析两个视图入口
  assert.match(railSource, /handleSelectAnalysisTab\('demand'\)/)
  assert.match(railSource, /handleSelectAnalysisTab\('monitoring'\)/)
})

test('App.vue 的 NAV_TABS 仅保留规划三项，inbox 走独立路由映射', () => {
  const navBlock = appSource.match(/const NAV_TABS = \[([\s\S]*?)\n\]/)?.[1] ?? ''
  const entries = [...navBlock.matchAll(/key:\s*'([^']+)'[^\n]*hash:\s*'([^']+)'/g)].map((m) => [m[1], m[2]])
  assert.deepEqual(entries, [
    ['sites', '#/planning/sites'],
    ['demand', '#/planning/overview'],
    ['monitoring', '#/monitoring/stations'],
  ])
  assert.doesNotMatch(navBlock, /collab\/inbox/)
  assert.match(appSource, /key:\s*'inbox',\s*hash:\s*'#\/collab\/inbox'/)
})

test('shouldConnectCollabSse 仅在登录后进入协同台或切到外业人员页签时建连', () => {
  const user = { username: 'owner' }
  // 未登录：任何页面或页签激活都不建连
  assert.equal(shouldConnectCollabSse(null, 'inbox', false), false)
  assert.equal(shouldConnectCollabSse(null, 'sites', true), false)
  assert.equal(shouldConnectCollabSse(undefined, 'inbox', true), false)
  // 规划三页未进入内嵌外业人员页签：不建连
  for (const tab of ['sites', 'demand', 'monitoring']) {
    assert.equal(shouldConnectCollabSse(user, tab, false), false)
  }
  // 进入协同台：建连
  assert.equal(shouldConnectCollabSse(user, 'inbox', false), true)
  // 「查看更多」切到外业人员页签（staffReviewActive）：建连
  assert.equal(shouldConnectCollabSse(user, 'sites', true), true)
  assert.equal(shouldConnectCollabSse(user, 'monitoring', true), true)
})

test('TopNavBar 移除报错单与独立审核弹窗入口，仅在外业人员页签激活 SSE', () => {
  assert.doesNotMatch(topNavSource, /StaffReviewModal/)
  assert.doesNotMatch(topNavSource, /staffModalOpen/)
  assert.doesNotMatch(topNavSource, /handleOpenStaffReview/)
  assert.doesNotMatch(topNavSource, /报错单与外业管理/)
  assert.doesNotMatch(topNavSource, /handleOpenProfileMore\('reports'\)/)
  assert.doesNotMatch(topNavSource, /handleOpenProfileMore\('staff'\)/)
  assert.match(topNavSource, /profileActiveNav\s*=\s*ref\(['"]analysis['"]\)/)
  assert.match(topNavSource, /profileActiveNav\.value\s*=\s*initialNav/)
  assert.match(topNavSource, /@active-nav-change/)
  // 打开「查看更多」看选址/方案对比不建连，切到外业人员页签才建连
  assert.match(
    topNavSource,
    /shouldConnectCollabSse\(\s*props\.authUser\s*,\s*props\.activeTab\s*,\s*profileModalOpen\.value\s*&&\s*profileActiveNav\.value\s*===\s*'staff'\s*,?\s*\)/,
  )
})

test('UserProfileCarrowModal 内置外业人员页签，不再引用报错单面板', () => {
  assert.doesNotMatch(carrowSource, /ErrorReportsPanel/)
  assert.doesNotMatch(carrowSource, /双端协同/)
  assert.doesNotMatch(carrowSource, /activeNav\s*===\s*'reports'/)
  const navBlock = carrowSource.match(/const navItems\s*=\s*computed\(\(\)\s*=>\s*\[([\s\S]*?)\n\]\s*\)/)?.[1] ?? ''
  const keys = [...navBlock.matchAll(/key:\s*'([^']+)'/g)].map((m) => m[1])
  assert.deepEqual(keys, ['analysis', 'plans', 'staff'])
  assert.match(
    carrowSource,
    /defineAsyncComponent\(\(\)\s*=>\s*import\(['"][^'"]*StaffReviewPanel\.vue['"]\)\)/,
  )
  assert.match(carrowSource, /active-nav-change/)
  assert.match(carrowSource, /搜索姓名、账号、勘察\/运维或班组/)
})

test('StaffReviewPanel 区分勘察与运维角色筛选并分组展示', () => {
  assert.match(staffPanelSource, /'survey'/)
  assert.match(staffPanelSource, /'ops'/)
  assert.match(staffPanelSource, /勘察人员/)
  assert.match(staffPanelSource, /运维人员/)
})

test('App.vue 不再渲染跨页 live-mobile-alert 浮条', () => {
  assert.doesNotMatch(appSource, /live-mobile-alert/)
  assert.doesNotMatch(appSource, /liveMobileAlert/)
})

test('App.vue 对运维协同组件与状态保持懒加载解耦', () => {
  // 禁止静态 import 运维协同壳、到站决策弹窗、回传工作台及其状态 composable
  assert.doesNotMatch(appSource, /^\s*import\s+(?!\()[\s\S]*?from\s+['"][^'"]*(?:useStaffRoster|useMobileCollabState|useStationInboxState)\.js['"]/m)
  assert.doesNotMatch(appSource, /^\s*import\s+\w+\s+from\s+['"][^'"]*(?:OpsCollabShell|ArrivalDecisionDialog|StationInboxWorkspace)\.vue['"]/m)
  assert.match(
    appSource,
    /(?:defineAsyncComponent|createAsyncPanel)\([\s\S]*?import\('\.\/features\/inbox\/components\/OpsCollabShell\.vue'\)/,
  )
})
