import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createRenderer, h, markRaw } from 'vue'
import { babelParse, compileScript, parse } from 'vue/compiler-sfc'
import { createAsyncErrorFallback } from '../../frontend/src/shared/layout/asyncPanel.js'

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

test('审计回归 II.2：异步页面脚本失败时渲染可见错误提示与重试按钮', () => {
  let retried = false
  const Fallback = createAsyncErrorFallback({
    title: '需求分析侧栏',
    variant: 'island',
    onRetry: () => { retried = true },
  })
  const node = tag => markRaw({ tag, props: {}, children: [] })
  const root = node('root')
  const renderer = createRenderer({
    createElement: node,
    createComment: node,
    createText: text => ({ ...node('#text'), text }),
    patchProp(el, key, _prev, val) { el.props[key] = val },
    insert(el, parent, anchor) {
      el.parent = parent
      const idx = parent.children.indexOf(anchor)
      parent.children.splice(idx < 0 ? parent.children.length : idx, 0, el)
    },
    remove(el) { el.parent.children = el.parent.children.filter(c => c !== el) },
    setText(el, val) { el.text = val },
    setElementText(el, val) { el.text = val },
    parentNode: el => el.parent,
    nextSibling: el => el.parent.children[el.parent.children.indexOf(el) + 1],
  })
  const app = renderer.createApp(() => h(Fallback))
  app.mount(root)
  const flatten = el => [el, ...el.children.flatMap(flatten)]
  const allText = flatten(root).map(n => n.text || '').join('')
  assert.match(allText, /需求分析侧栏加载失败/)
  assert.match(allText, /重试加载/)
  const retryBtn = flatten(root).find(n => n.props.class === 'async-panel-retry-btn')
  assert.ok(retryBtn)
  retryBtn.props.onClick()
  assert.equal(retried, true)
  app.unmount()
})

test('分包与错误边界回归：无动静态混用协同 composable、重组件统一错误边界且切区/登出清缓存', () => {
  const opsShell = read('features/inbox/components/OpsCollabShell.vue')
  const mapCard = read('features/map/components/DemandMapCard.vue')
  const mobileCollab = read('features/service/composables/useMobileCollabState.js')
  const opImpact = read('features/inbox/models/operationalImpactStandard.js')

  // useMobileCollabState 仅动态导入，OpsCollabShell 不再静态导入它
  assert.doesNotMatch(opsShell, /^\s*import\s+[\s\S]*?useMobileCollabState\.js/m)
  // useStaffRoster 仅由 useMobileCollabState 静态导入并重导出，App.vue 不再单独动态导入它
  assert.doesNotMatch(app, /import\(['"][^'"]*useStaffRoster\.js['"]\)/)
  assert.match(mobileCollab, /export\s*\{\s*useStaffRoster\s*\}\s*from\s*['"]\.\/useStaffRoster\.js['"]/)
  // operationalImpactStandard 不再把整个 stationInboxModel / city3dStations 拖入首屏主包
  assert.doesNotMatch(opImpact, /stationInboxModel\.js/)
  // 异步重组件统一使用 createAsyncPanel 接入错误边界
  assert.match(app, /const\s+OpsCollabShell\s*=\s*createAsyncPanel\(/)
  assert.match(overlays, /const\s+SiteLocal3DModal\s*=\s*createAsyncPanel\(/)
  assert.match(mapCard, /const\s+Weidu3DCityCanvas\s*=\s*createAsyncPanel\(/)
  // 切区、登出与卸载时清理共享路网与全时段缓存
  assert.match(app, /clearStationTravelCache\(\)/)
  assert.match(app, /clearAllPeriodBaselineCache\(\)/)
})
