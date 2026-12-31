import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { effectScope, ref } from 'vue'
import { escapeHtml } from '../../frontend/src/shared/utils/html.js'
import { buildArcPathWgs84 } from '../../frontend/src/shared/utils/geoArc.js'
import { usePanelWidthResize } from '../../frontend/src/shared/composables/usePanelWidthResize.js'
import { useFloatingTooltip } from '../../frontend/src/shared/composables/useFloatingTooltip.js'
import * as collabHelpers from '../../frontend/src/features/service/models/mobileCollabHelpers.js'
import * as collabState from '../../frontend/src/features/service/composables/useMobileCollabState.js'
import { STAFF_ROLE, STAFF_STATUS } from '../../frontend/src/features/service/models/staffConstants.js'
import { STAFF_ROLE as RE_STAFF_ROLE, STAFF_STATUS as RE_STAFF_STATUS } from '../../frontend/src/features/service/composables/useStaffRoster.js'

test('escapeHtml 完整转义 HTML 特殊字符并安全处理 null/undefined', () => {
  assert.equal(escapeHtml(null), '')
  assert.equal(escapeHtml(undefined), '')
  assert.equal(escapeHtml(0), '0')
  assert.equal(
    escapeHtml(`<script a="1" b='2'>x & y</script>`),
    '&lt;script a=&quot;1&quot; b=&#39;2&#39;&gt;x &amp; y&lt;/script&gt;',
  )
})

test('buildArcPathWgs84 生成起终点准确、中点偏移的平滑弧线并拦截退化输入', () => {
  assert.deepEqual(buildArcPathWgs84(null, [113.8, 34.0]), [])
  assert.deepEqual(buildArcPathWgs84([113.8, 34.0], [113.8, 34.0]), [[113.8, 34.0], [113.8, 34.0]])

  const pts = buildArcPathWgs84([113.82, 34.02], [113.86, 34.04], 10)
  assert.equal(pts.length, 11)
  assert.deepEqual(pts[0], [113.82, 34.02])
  assert.ok(Math.abs(pts[10][0] - 113.86) < 1e-9)
  assert.ok(Math.abs(pts[10][1] - 34.04) < 1e-9)
  // 中点应偏离弦中点
  const mid = pts[5]
  assert.ok(Math.hypot(mid[0] - 113.84, mid[1] - 34.03) > 1e-4)
})

test('usePanelWidthResize 支持左右边缘拖拽限位、disabled 拦截、blur 结束与作用域卸载清理', () => {
  const prevWindow = globalThis.window
  const listeners = new Map()
  globalThis.window = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
  }
  const emitWindow = (type, evt) => {
    for (const fn of [...(listeners.get(type) || [])]) fn(evt)
  }

  try {
    const scope = effectScope()
    const disabled = ref(false)
    const api = scope.run(() => usePanelWidthResize({
      defaultWidth: 320,
      minWidth: 296,
      maxWidth: 440,
      edge: 'right',
      disabled,
    }))

    assert.equal(api.panelStyle.value, undefined)
    let prevented = false
    api.startWidthResize({ button: 0, clientX: 300, preventDefault() { prevented = true } })
    assert.equal(prevented, true)
    assert.equal(api.isResizing.value, true)

    emitWindow('pointermove', { clientX: 360 })
    assert.equal(api.customWidth.value, 380)
    assert.deepEqual(api.panelStyle.value, { width: '380px' })

    // 超出上下限应被钳位
    emitWindow('pointermove', { clientX: 600 })
    assert.equal(api.customWidth.value, 440)
    emitWindow('pointermove', { clientX: 100 })
    assert.equal(api.customWidth.value, 296)

    // 窗口失焦应结束拖拽并释放全部监听
    emitWindow('blur', {})
    assert.equal(api.isResizing.value, false)
    assert.equal(listeners.get('pointermove')?.size || 0, 0)

    // disabled=true 时拒绝启动拖拽
    disabled.value = true
    api.startWidthResize({ button: 0, clientX: 300, preventDefault() {} })
    assert.equal(api.isResizing.value, false)

    // 拖拽中途销毁作用域时自动清理监听
    disabled.value = false
    api.startWidthResize({ button: 0, clientX: 300, preventDefault() {} })
    assert.equal(listeners.get('pointermove')?.size, 1)
    scope.stop()
    assert.equal(listeners.get('pointermove')?.size || 0, 0)
    assert.equal(api.isResizing.value, false)
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  }
})

test('useFloatingTooltip 延迟显示、Esc 关闭且作用域销毁后不再触发过期定时器', async () => {
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const docListeners = new Map()
  globalThis.window = { innerHeight: 800 }
  globalThis.document = {
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn)
    },
  }

  try {
    const scope = effectScope()
    const tip = scope.run(() => useFloatingTooltip({ width: 240, delayMs: 25 }))
    const target = { getBoundingClientRect: () => ({ left: 500, top: 120 }) }

    tip.showTip('sat', { currentTarget: target }, '保障率说明')
    assert.equal(tip.activeKey.value, '')
    await new Promise(resolve => setTimeout(resolve, 45))
    assert.equal(tip.activeKey.value, 'sat')
    assert.equal(tip.tipText.value, '保障率说明')
    assert.equal(tip.tipStyle.value.left, '250px')

    // Escape 键关闭浮层并解绑监听
    for (const fn of [...(docListeners.get('keydown') || [])]) fn({ key: 'Escape' })
    assert.equal(tip.activeKey.value, '')
    assert.equal(tip.tipText.value, '')
    assert.equal(docListeners.get('keydown')?.size || 0, 0)

    // 定时器等待期间销毁作用域，不得再弹出
    tip.showTip('gap', { currentTarget: target }, '缺口说明')
    scope.stop()
    await new Promise(resolve => setTimeout(resolve, 45))
    assert.equal(tip.activeKey.value, '')
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  }
})

test('协同纯模型与常量已从状态 composable 解耦并保持向后兼容重导出', () => {
  assert.strictEqual(collabState.findStationInList, collabHelpers.findStationInList)
  assert.strictEqual(collabState.getStationLockedBays, collabHelpers.getStationLockedBays)
  assert.strictEqual(collabState.getStationLatestSurvey, collabHelpers.getStationLatestSurvey)
  assert.strictEqual(collabState.matchStationToRecord, collabHelpers.matchStationToRecord)
  assert.strictEqual(RE_STAFF_ROLE, STAFF_ROLE)
  assert.strictEqual(RE_STAFF_STATUS, STAFF_STATUS)

  // 服务地图切回单站模式或离场/进 3D 时必须清理 hoveredServiceStationId
  const serviceMapLayers = readFileSync(
    new URL('../../frontend/src/features/service/composables/useServiceMapLayers.js', import.meta.url),
    'utf8',
  )
  assert.match(serviceMapLayers, /selectedServiceGridId\.value = ''\s+hoveredServiceStationId\.value = ''/)
  assert.match(serviceMapLayers, /if \(!monitoring \|\| in3D\) hoveredServiceStationId\.value = ''/)
})
