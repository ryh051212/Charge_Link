import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { computed, createRenderer, nextTick, ref } from 'vue'
import { compileScript, compileStyle, parse } from 'vue/compiler-sfc'
import { shouldConnectCollabSse } from '../../frontend/src/shared/layout/collabSsePolicy.js'
import { useTopNavCollabStream } from '../../frontend/src/shared/layout/useTopNavCollabStream.js'

const layout = new URL('../../frontend/src/shared/layout/', import.meta.url)
const source = readFileSync(new URL('TopNavBar.vue', layout), 'utf8')
const css = readFileSync(new URL('TopNavBar.css', layout), 'utf8')
const { descriptor, errors } = parse(source, { filename: 'TopNavBar.vue' })

test('顶栏不超过 650 行，模板绑定完整，保留账号弹窗与测量快捷键', () => {
  const lines = source.trimEnd().split(/\r?\n/).length
  assert.ok(lines <= 650, `TopNavBar.vue 有 ${lines} 行`)
  assert.deepEqual(errors, [])
  const { content } = compileScript(descriptor, { id: 'topnav', inlineTemplate: true })
  assert.deepEqual(content.match(/\b_ctx\.\w+/g) ?? [], [])
  assert.ok(/useTopNavCollabStream\(\{/.test(source))
  assert.ok(/defineExpose\(\{\s*handleOpenProfileMore\s*\}\)/.test(source))
  assert.ok(/UserProfileCarrowModal = defineAsyncComponent\(\(\) => import\(['"][^'"]*UserProfileCarrowModal\.vue['"]\)\)/.test(source))
  assert.ok(source.includes("addEventListener('keydown', handleDocKeydown)"))
  assert.ok(source.includes('MEASURE_TOOL_OPTIONS.find'))
  assert.ok(!/toolsMenuOpen|toolsMenuRef|activeMeasureMeta|toggleToolsMenu|switchWeekendNight|handleChooseMeasureTool|handleClearAllMeasurements|handleExitMeasureTool/.test(source))
})

test('外部样式仍由顶栏 scoped 编译，保留路况色、暗色主题和交互状态', () => {
  assert.equal(descriptor.styles.length, 1)
  assert.equal(descriptor.styles[0].src, './TopNavBar.css')
  assert.equal(descriptor.styles[0].scoped, true)
  const result = compileStyle({ source: css, filename: 'TopNavBar.css', id: 'data-v-topnav', scoped: true })
  assert.deepEqual(result.errors, [])
  assert.ok(result.code.includes('.top-navbar[data-v-topnav]'))
  assert.ok(/\.top-navbar\s*\{[^}]*\bheight:\s*48px;/.test(css))
  assert.ok(css.includes(':global(:root[data-theme="dark"])'))
  assert.ok(source.includes('`is-${props.roadScenario.tone}`'))
  for (const tone of ['smooth', 'slow', 'congested']) {
    assert.ok(css.includes(`.road-scenario-pill.is-${tone} .road-scenario-dot`), tone)
  }
  for (const state of ['open', 'active', 'dark-active', 'spinning', 'popover-open', 'sim', 'base', 'demo']) {
    assert.ok(css.includes(`.is-${state}`), state)
  }
  assert.ok(!/fdm-|felt-tools-wrap|felt-tool-trigger|felt-dropdown-menu|reset-morning-btn/.test(css + source))
})

test('外业与协同台复用 SSE，未读轮询仅随协同台启停，重连补名单且卸载后忽略迟到事件', async (t) => {
  const streams = []
  const events = []
  const statuses = []
  const polls = []
  let refreshCount = 0
  class TestStream extends EventTarget {
    constructor() {
      super()
      streams.push(this)
    }
    close() { this.closed = true }
  }
  const globals = {
    EventSource: TestStream,
    document: new EventTarget(),
    window: { EventSource: TestStream, setTimeout, clearTimeout },
  }
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else delete globalThis[key]
    })
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
    polls.push(signal)
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  })

  const authUser = ref({ username: 'planner' })
  const activeTab = ref('sites')
  const staffOpen = ref(false)
  const isInboxTab = computed(() => activeTab.value === 'inbox')
  const renderer = createRenderer({ insert() {}, remove() {}, createComment: () => ({}) })
  const app = renderer.createApp({
    setup() {
      useTopNavCollabStream({
        reportsActive: computed(() => shouldConnectCollabSse(authUser.value, activeTab.value, staffOpen.value)),
        unreadPollingActive: computed(() => Boolean(authUser.value) && isInboxTab.value),
        authUser, isInboxTab,
        roster: { refresh: () => { refreshCount++ } },
        onLiveEvent: event => events.push(event.name),
        onSseStatusChange: status => statuses.push(status),
        onAuthCleared: () => { staffOpen.value = false },
        onSessionExpired: () => assert.fail('取消轮询不应使登录失效'),
      })
      return () => null
    },
  })
  let openAfterUnmount
  app.mount({})
  try {
    assert.equal(streams.length, 0)
    staffOpen.value = true
    await nextTick()
    const stream = streams[0]
    stream.onopen()
    assert.equal(refreshCount, 0)
    assert.equal(polls.length, 0)
    stream.dispatchEvent(new MessageEvent('fault.created', { data: '{}' }))
    stream.dispatchEvent(new MessageEvent('staff.registered', { data: '{}' }))
    assert.deepEqual(events, ['staff.registered'])
    stream.onerror()
    stream.onopen()
    assert.equal(refreshCount, 1)

    activeTab.value = 'inbox'
    await nextTick()
    assert.equal(streams.length, 1)
    assert.equal(polls.length, 1)
    stream.dispatchEvent(new MessageEvent('fault.created', { data: '{}' }))
    assert.deepEqual(events, ['staff.registered', 'fault.created'])
    activeTab.value = 'demand'
    await nextTick()
    assert.equal(polls[0].aborted, true)
    assert.ok(!stream.closed)
    const lateOpen = stream.onopen
    authUser.value = null
    await nextTick()
    assert.equal(staffOpen.value, false)
    assert.equal(stream.closed, true)
    lateOpen()
    assert.equal(statuses.at(-1), false)

    authUser.value = { username: 'other' }
    activeTab.value = 'inbox'
    await nextTick()
    openAfterUnmount = streams[1].onopen
  } finally {
    app.unmount()
  }
  openAfterUnmount()
  assert.equal(statuses.at(-1), false)
  assert.equal(streams[1].closed, true)
  assert.equal(polls[1].aborted, true)
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(polls.length, 2)
})
