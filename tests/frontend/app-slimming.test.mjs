import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { babelParse, compileScript, parse } from 'vue/compiler-sfc'

const read = path => readFileSync(new URL(`../../frontend/src/${path}`, import.meta.url), 'utf8')
const app = read('App.vue')
const overlays = read('features/sites/components/SiteWorkspaceOverlays.vue')
const composables = {
  useAppAuthSession: 'auth',
  useLiveTraffic: 'service',
  useMap3DAndView: 'map',
  useSiteWorkspace: 'sites',
}

test('App.vue 保持薄壳，组装四个业务模块和选址浮层', () => {
  const lines = app.trimEnd().split(/\r?\n/).length
  assert.ok(lines <= 700, `App.vue 有 ${lines} 行，上限 700`)
  for (const name of Object.keys(composables)) {
    assert.ok(new RegExp(`\\b${name}\\s*\\(`).test(app), `App 未调用 ${name}`)
  }
  assert.ok(/<SiteWorkspaceOverlays\s+[^>]*:site="siteWorkspace"/.test(app))
  assert.ok(/<SitePlansModal\b/.test(app), '跨页地区导入不能随选址浮层卸载')
  for (const key of ['collabStaff', 'stationReliability', 'openArrivalDecision']) {
    assert.ok(app.includes(`provide('${key}',`), `根组件缺少 ${key}`)
  }
})

test('根壳与选址浮层模板没有拆分遗留的未绑定变量', () => {
  for (const [id, source] of Object.entries({ app, overlays })) {
    const { descriptor } = parse(source)
    const { content } = compileScript(descriptor, { id, inlineTemplate: true })
    assert.deepEqual(content.match(/\b_ctx\.\w+/g) ?? [], [], id)
  }
})

test('根壳、选址浮层与四个组合函数均不静态引入协同业务或重型弹窗', () => {
  const scripts = {
    app: parse(app).descriptor.scriptSetup.content,
    overlays: parse(overlays).descriptor.scriptSetup.content,
  }
  for (const [name, feature] of Object.entries(composables)) {
    scripts[name] = read(`features/${feature}/composables/${name}.js`)
  }
  const lazyModules = new Set([
    'OpsCollabShell', 'ArrivalDecisionDialog', 'StationInboxWorkspace', 'StaffReviewPanel',
    'useStaffRoster', 'useMobileCollabState', 'useStationInboxState',
    'SiteSuggestionDetailCard', 'SiteLocal3DModal', 'SiteStationConfigModal', 'SitePlansModal',
    'RegionCompareModal', 'AiAssistantPanel', 'TopNavBar', 'ServiceStationDrawer',
  ])
  for (const [name, source] of Object.entries(scripts)) {
    // 只检查顶层 import / re-export，避免把函数内的动态 import 当成静态依赖。
    const { program } = babelParse(source, { sourceType: 'module' })
    for (const node of program.body) {
      if (!node.source) continue
      const moduleName = node.source.value.split('/').pop().split('.')[0]
      assert.ok(!lazyModules.has(moduleName), `${name} 静态引入了 ${moduleName}`)
    }
  }
  assert.ok(/await import\(['"][^'"]*\/useMobileCollabState\.js['"]\)/.test(scripts.useMap3DAndView))
})
