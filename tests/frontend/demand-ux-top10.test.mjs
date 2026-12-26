import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileScript, compileStyle, parse } from 'vue/compiler-sfc'

const filename = 'DemandLeftIsland.vue'
const source = readFileSync(new URL(`../../frontend/src/features/map/components/${filename}`, import.meta.url), 'utf8')
const { descriptor, errors } = parse(source, { filename })
const script = descriptor.scriptSetup.content
const template = descriptor.template.content
const css = descriptor.styles[0].content

test('需求概览沿用上游顺序取前十，显示排名、网格、相对指数与主导功能', () => {
  assert.deepEqual(errors, [])
  const { content } = compileScript(descriptor, { id: 'demand-top10', inlineTemplate: true })
  assert.deepEqual(content.match(/\b_ctx\.\w+/g) ?? [], [])
  assert.ok(/ctx\.value\.topDemandGrids\s*\|\|\s*\[\]\)\.slice\(0, 10\)/.test(script))
  assert.ok(/topDemandGrids\.value\.slice\(0, 3\)/.test(script))
  assert.ok(template.includes('v-if="topDemandSummary.length && !hotGridOpen" class="hot-grid-summary"'))
  assert.ok(template.includes('v-for="(item, index) in topDemandGrids"'))
  assert.ok(template.includes(':style="getHotGridBarStyle(item, index)"'))
  assert.ok(template.includes('class="hot-grid-bar"'))
  assert.ok(template.includes('{{ index + 1 }}'))
  assert.ok(template.includes('{{ item.gridId }}'))
  assert.ok(template.includes('formatDemandIndex(item.demandIndex)'))
  assert.ok(script.includes("Number.isFinite(value) ? value.toFixed(1) : '—'"))
  assert.ok(template.includes("item.dominantLabel || '—'"))
  assert.ok(template.includes(':aria-current="item.gridId === props.selectedGrid?.gridId'))
  assert.ok(template.includes("emit('focus-grid', item.gridSummary)"))
  assert.ok(template.includes("emit('retry-pois')"))
})

test('默认收起且隐藏项不可聚焦；再次点击按钮、点击面板内抽屉外区域、Escape、切页及折叠均可收起', () => {
  assert.ok(script.includes('const hotGridOpen = ref(false)'))
  assert.ok(template.includes(':aria-expanded="hotGridOpen"'))
  assert.ok(template.includes('aria-controls="hot-grid-drawer"'))
  assert.ok(template.includes(':inert="!hotGridOpen"'))
  assert.ok(template.includes('@click="hotGridOpen = !hotGridOpen"'))
  assert.ok(template.includes('@click.capture="handlePanelClick"'))
  assert.ok(script.includes('hotGridToggleRef.value?.contains(event.target)'))
  assert.ok(script.includes('hotGridDrawerRef.value?.contains(event.target)'))
  assert.ok(/watch\(\[activeTab, collapsed\][^{]*\{\s*hotGridOpen\.value = false/.test(script))
  assert.ok(script.includes("event.key !== 'Escape'"))
  for (const method of ['addEventListener', 'removeEventListener']) {
    assert.ok(script.includes(`document.${method}('keydown', handleHotGridEscape)`))
  }
})

test('默认横向三列摘要，展开后用内嵌比例条区分前十名差距，支持减弱动效与等宽数字', () => {
  const result = compileStyle({ source: css, filename, id: 'data-v-demand-top10', scoped: true })
  assert.deepEqual(result.errors, [])
  assert.ok(/\.hot-grid-summary\s*\{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/.test(css))
  assert.ok(/\.hot-grid-summary-id\s*\{[^}]*text-overflow: ellipsis/.test(css))
  assert.ok(/\.hot-grid-bar\s*\{[^}]*width: var\(--bar-width/.test(css))
  assert.ok(/\.hot-grid-drawer\s*\{[^}]*grid-template-rows: 0fr;[^}]*transition: grid-template-rows/.test(css))
  assert.ok(/\.hot-grid-drawer\.is-open\s*\{[^}]*grid-template-rows: 1fr/.test(css))
  assert.ok(/\.hot-grid-toggle\[aria-expanded="true"\] svg\s*\{[^}]*rotate\(45deg\)/.test(css))
  assert.ok(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.hot-grid-drawer,\s*\.hot-grid-toggle svg\s*\{\s*transition: none/.test(css))
  assert.ok(/\.hot-grid-btn\s*\{[^}]*font-variant-numeric: tabular-nums/.test(css))
  assert.ok(/\.hot-grid-btn\[aria-current="true"\]\s*\{[^}]*box-shadow: inset 0 0 0 1px/.test(css))
})
