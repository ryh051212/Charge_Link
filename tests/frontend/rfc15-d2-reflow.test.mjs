import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const readSource = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')

const railSource = readSource('frontend/src/features/sites/components/SiteLeftToolRail.vue')
const detailCardSource = readSource('frontend/src/features/sites/components/SiteSuggestionDetailCard.vue')
const appSource = readSource('frontend/src/App.vue')
const overlaysSource = readSource('frontend/src/features/sites/components/SiteWorkspaceOverlays.vue')
const serviceDrawerSource = readSource('frontend/src/features/service/components/ServiceStationDrawer.vue')
const inboxWorkspaceSource = readSource('frontend/src/features/inbox/components/StationInboxWorkspace.vue')

// 用布尔断言避免失败时把整份 SFC 输出到终端。
const expectMatch = (source, pattern, message) => assert.ok(pattern.test(source), message)
const expectNoMatch = (source, pattern, message) => assert.ok(!pattern.test(source), message)

test('SiteLeftToolRail 图层弹窗提供「市民建站建议（民意参考）」开关并触发 toggle-site-suggestions', () => {
  expectMatch(railSource, /showSiteSuggestions:\s*false/, 'layerState 默认应包含 showSiteSuggestions: false')
  expectMatch(railSource, /'toggle-site-suggestions'/, 'defineEmits 应声明 toggle-site-suggestions')
  expectMatch(railSource, /props\.layerState\?\.showSiteSuggestions/, '开关行应读取 layerState.showSiteSuggestions')
  expectMatch(railSource, /emit\(\s*'toggle-site-suggestions'\s*\)/, '点击应触发 toggle-site-suggestions')
  expectMatch(railSource, /市民建站建议（民意参考）/, '应显示「市民建站建议（民意参考）」文案')
  expectMatch(railSource, /hasLayerActive = computed\([\s\S]{0,400}?showSiteSuggestions/, '民意层开启时图层按钮应进入激活态')
})

test('SiteSuggestionDetailCard 接收约定 props，展示画像/坐标口径并可保存规划进度回音壁', () => {
  for (const prop of ['suggestion', 'summary', 'saving', 'error']) {
    expectMatch(detailCardSource, new RegExp(`${prop}:\\s*\\{`), `缺少 prop: ${prop}`)
  }
  expectMatch(detailCardSource, /defineEmits\(\[\s*'close',\s*'save-progress'\s*\]\)/, '应声明 close 与 save-progress')

  // 四个规划阶段与公开回复字段
  for (const stage of ['collected', 'survey_dispatched', 'shortlisted', 'planned']) {
    expectMatch(detailCardSource, new RegExp(`'${stage}'`), `缺少规划阶段: ${stage}`)
  }
  expectMatch(detailCardSource, /progress_stage/, '应使用 progress_stage')
  expectMatch(detailCardSource, /public_reply/, '应使用 public_reply')
  expectMatch(
    detailCardSource,
    /emit\(\s*'save-progress'\s*,\s*\{[\s\S]{0,160}?id[\s\S]{0,160}?progress_stage[\s\S]{0,160}?public_reply[\s\S]{0,40}?\}\s*\)/,
    '保存应 emit save-progress({ id, progress_stage, public_reply })',
  )

  // 民意画像与坐标口径提示
  expectMatch(detailCardSource, /共识人数/, '应展示共识人数')
  expectMatch(detailCardSource, /scene_breakdown/, '应读取 scene_breakdown')
  expectMatch(detailCardSource, /time_pref_breakdown/, '应读取 time_pref_breakdown')
  expectMatch(detailCardSource, /GCJ-02/, '应提示 GCJ-02 原始口径')
  expectMatch(detailCardSource, /WGS84/, '应提示 WGS84 规划口径')
  expectMatch(detailCardSource, /wgs84_lng/, '应展示 wgs84_lng')
  expectMatch(detailCardSource, /wgs84_lat/, '应展示 wgs84_lat')

  // 亮暗主题均使用全局主题变量，不写死单一亮色背景
  expectMatch(detailCardSource, /var\(--text-primary/, '应使用 --text-primary 主题变量')
  expectMatch(detailCardSource, /var\(--panel-plain-bg/, '应使用 --panel-plain-bg 主题变量')
})

test('ServiceStationDrawer 已彻底移除拥挤分布前端组件与众包汇总请求', () => {
  expectNoMatch(serviceDrawerSource, /拥挤分布|crowd-summary|fetchStationCrowdSummary/, '服务抽屉不应再保留拥挤分布区块或众包请求')
  const reflowApiSource = readSource('frontend/src/features/sites/api/publicReflowApi.js')
  expectNoMatch(reflowApiSource, /fetchStationCrowdSummary/, 'publicReflowApi 不应再保留已移除的拥挤汇总前端封装')
})

test('StationInboxWorkspace 懒加载 StationQrExportModal，不静态引入导出弹窗', () => {
  expectMatch(
    inboxWorkspaceSource,
    /defineAsyncComponent\(\s*\(\)\s*=>\s*import\(\s*['"][^'"]*StationQrExportModal\.vue['"]\s*\)\s*\)/,
    'StationQrExportModal 应通过 defineAsyncComponent 懒加载',
  )
  expectNoMatch(
    inboxWorkspaceSource,
    /^\s*import\s+(?!\()[\s\S]*?from\s+['"][^'"]*StationQrExportModal\.vue['"]/m,
    '不得静态 import StationQrExportModal',
  )
  expectMatch(inboxWorkspaceSource, /StationQrExportModal/, '应引用 StationQrExportModal')
})

test('选址浮层懒加载 SiteSuggestionDetailCard 且首屏不静态引入运维协同包', () => {
  expectMatch(
    overlaysSource,
    /(?:defineAsyncComponent|createAsyncPanel)\(\s*\(\)\s*=>\s*import\(\s*['"][^'"]*SiteSuggestionDetailCard\.vue['"]\s*\)/,
    'SiteSuggestionDetailCard 应通过异步懒加载包装器按需加载',
  )
  expectNoMatch(
    appSource,
    /^\s*import\s+(?!\()[\s\S]*?from\s+['"][^'"]*SiteSuggestionDetailCard\.vue['"]/m,
    '不得静态 import SiteSuggestionDetailCard',
  )
  expectNoMatch(
    appSource,
    /^\s*import\s+(?!\()[\s\S]*?from\s+['"][^'"]*(?:useStaffRoster|useMobileCollabState|useStationInboxState)\.js['"]/m,
    '不得静态引入运维协同状态 composable',
  )
  expectNoMatch(
    appSource,
    /^\s*import\s+\w+\s+from\s+['"][^'"]*(?:OpsCollabShell|ArrivalDecisionDialog|StationInboxWorkspace)\.vue['"]/m,
    '不得静态引入运维协同组件',
  )
})
