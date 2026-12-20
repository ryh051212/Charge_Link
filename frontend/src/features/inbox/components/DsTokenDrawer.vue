<script setup>
import { onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { DS_LAYOUT_RANGES, DS_MODULES, DS_PRESETS, DS_TOKEN_CHOICES, DS_TOKEN_RANGES } from '../composables/useDesignSystemTokens.js'

const props = defineProps({
  tokens: { type: Object, required: true },
  returnFocus: { type: Object, default: null },
  feedProgressMode: { type: String, default: 'stage' },
})
const emit = defineEmits(['reset', 'update:feedProgressMode'])
const open = defineModel('open', { type: Boolean, default: false })
const { settings, activePreset, storageAvailable, applyPreset, setToken, setLayout, setModule, reset } = props.tokens

const FEED_PROGRESS_CHOICES = {
  stage: '处置进度',
  impact: '站桩影响',
  urgency: '紧急度',
}

function handleReset() {
  reset()
  emit('update:feedProgressMode', 'stage')
  emit('reset')
}
const dialog = ref(null)
const titleId = useId()
const descriptionId = useId()
let opener = null

const colorFields = { accent: '强调色', surfaceTone: '底色', statusSaturation: '状态色强度' }
const surfaceFields = { surfaceStyle: '表面层次', shadowLevel: '阴影' }
const layoutFields = [
  { key: 'midHeight', label: '中部面板高度', unit: 'px' },
  { key: 'splitPct', label: '左栏宽度占比', unit: '%' },
  { key: 'feedHeight', label: '回传表高度', unit: 'px' },
]
const scaleFields = [
  { key: 'fontScale', label: '字号', unit: '×' },
  { key: 'density', label: '间距', unit: '×' },
  { key: 'radiusPreset', label: '圆角', unit: '×' },
  { key: 'iconStroke', label: '图标线宽', unit: 'px' },
]

function closeDialog() {
  if (!dialog.value?.open) return
  dialog.value.close()
  if (opener?.isConnected) opener.focus({ preventScroll: true })
  opener = null
}

function syncDialog() {
  const panel = dialog.value
  if (!panel) return
  if (!open.value) {
    closeDialog()
    return
  }
  if (panel.open) return
  opener = props.returnFocus ?? panel.ownerDocument.activeElement
  panel.showModal()
}

function handleKeydown(event) {
  if (event.key !== 'Tab') return
  const panel = dialog.value
  const controls = panel.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')
  const first = controls[0]
  const last = controls[controls.length - 1]
  const focused = panel.ownerDocument.activeElement
  if (event.shiftKey && focused === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && focused === last) {
    event.preventDefault()
    first.focus()
  }
}

watch(open, syncDialog, { flush: 'post' })
onMounted(syncDialog)
onBeforeUnmount(closeDialog)
</script>

<template>
  <dialog
    ref="dialog"
    class="ds-drawer"
    :aria-labelledby="titleId"
    :aria-describedby="descriptionId"
    @cancel.prevent="open = false"
    @keydown.stop="handleKeydown"
    @keyup.stop
  >
    <div class="ds-drawer__layout">
      <header class="ds-drawer__header">
        <div>
          <h2 :id="titleId">面板调优</h2>
          <p :id="descriptionId">调整立即生效，只影响站点运维协同台。</p>
        </div>
        <button type="button" class="ds-drawer__close" aria-label="关闭面板调优" autofocus @click="open = false">
          <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round">
            <path d="m5.5 5.5 9 9m0-9-9 9" />
          </svg>
        </button>
      </header>

      <div class="ds-drawer__body">
        <fieldset class="ds-drawer__section">
          <legend>外观预设</legend>
          <div class="ds-drawer__presets">
            <button
              v-for="preset in DS_PRESETS"
              :key="preset.id"
              type="button"
              :aria-pressed="activePreset === preset.id"
              @click="applyPreset(preset.id)"
            >
              {{ preset.label }}
            </button>
          </div>
        </fieldset>

        <fieldset class="ds-drawer__section">
          <legend>配色</legend>
          <label v-for="(label, key) in colorFields" :key="key" class="ds-drawer__row">
            <span>{{ label }}</span>
            <select :value="settings[key]" @change="setToken(key, $event.target.value)">
              <option v-for="(name, value) in DS_TOKEN_CHOICES[key]" :key="value" :value="value">{{ name }}</option>
            </select>
          </label>
        </fieldset>

        <fieldset class="ds-drawer__section">
          <legend>视觉尺度</legend>
          <label v-for="{ key, label, unit } in scaleFields" :key="key" class="ds-drawer__row">
            <span>{{ label }}</span>
            <span class="ds-drawer__slider">
              <input
                type="range"
                v-bind="DS_TOKEN_RANGES[key]"
                :value="settings[key]"
                :aria-valuetext="`${settings[key].toFixed(2)} ${unit}`"
                @input="setToken(key, $event.target.valueAsNumber)"
              >
              <span aria-hidden="true" class="ds-drawer__value">{{ settings[key].toFixed(2) }} {{ unit }}</span>
            </span>
          </label>
        </fieldset>

        <fieldset class="ds-drawer__section">
          <legend>面板尺寸</legend>
          <label v-for="{ key, label, unit } in layoutFields" :key="key" class="ds-drawer__row">
            <span>{{ label }}</span>
            <span class="ds-drawer__slider">
              <input
                type="range"
                v-bind="DS_LAYOUT_RANGES[key]"
                :value="settings.layout[key]"
                :aria-valuetext="`${settings.layout[key]} ${unit}`"
                @input="setLayout({ [key]: $event.target.valueAsNumber })"
              >
              <span aria-hidden="true" class="ds-drawer__value">{{ settings.layout[key] }} {{ unit }}</span>
            </span>
          </label>
        </fieldset>

        <fieldset class="ds-drawer__section">
          <legend>质感</legend>
          <label v-for="(label, key) in surfaceFields" :key="key" class="ds-drawer__row">
            <span>{{ label }}</span>
            <select :value="settings[key]" @change="setToken(key, $event.target.value)">
              <option v-for="(name, value) in DS_TOKEN_CHOICES[key]" :key="value" :value="value">{{ name }}</option>
            </select>
          </label>
        </fieldset>

        <fieldset class="ds-drawer__section">
          <legend>展示模块与表列</legend>
          <div class="ds-drawer__modules">
            <label v-for="(label, key) in DS_MODULES" :key="key" class="ds-drawer__module">
              <input type="checkbox" :checked="settings.modules[key]" @change="setModule(key, $event.target.checked)">
              <span>{{ label }}</span>
            </label>
          </div>
          <label class="ds-drawer__row" style="margin-top: 8px">
            <span>回传表指标列</span>
            <select
              :value="props.feedProgressMode"
              @change="emit('update:feedProgressMode', $event.target.value)"
            >
              <option v-for="(name, value) in FEED_PROGRESS_CHOICES" :key="value" :value="value">{{ name }}</option>
            </select>
          </label>
        </fieldset>
      </div>

      <footer class="ds-drawer__footer">
        <p role="status">
          {{ storageAvailable ? '设置保存在此浏览器' : '无法在此浏览器保存，仅当前页面有效' }}
        </p>
        <button type="button" @click="handleReset">恢复默认</button>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
/* finesse · component: token drawer · register=product
 * 中文标签与原生控件承载调参，不额外添加装饰层或全局键盘监听。 */
.ds-drawer {
  position: fixed;
  inset: var(--ds-space-4) var(--ds-space-4) var(--ds-space-4) auto;
  box-sizing: border-box;
  width: min(412px, calc(100% - 2 * var(--ds-space-4)));
  height: auto;
  max-width: none;
  max-height: none;
  padding: 0;
  margin: 0;
  overflow: hidden;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-shell);
  background: var(--ds-surface-panel);
  box-shadow: var(--ds-shadow-float);
  color: var(--ds-text-1);
  font: var(--ds-font-body)/1.5 var(--ds-font-sans);
  font-variant-numeric: tabular-nums;
  accent-color: var(--ds-accent);
}

.ds-drawer::backdrop {
  background: var(--ds-backdrop, rgb(17 28 46 / 25%));
}

.ds-drawer__layout {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  max-height: 100%;
  height: 100%;
}

.ds-drawer__header,
.ds-drawer__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--ds-space-3);
  padding: var(--ds-space-3) var(--ds-space-5);
  background: var(--ds-surface);
}

.ds-drawer__header { border-bottom: 1px solid var(--ds-border); }
.ds-drawer__footer { border-top: 1px solid var(--ds-border); }

.ds-drawer h2 {
  margin: 0;
  font-size: var(--ds-font-title);
  line-height: 1.2;
  font-weight: 650;
}

.ds-drawer p {
  margin: 0;
  color: var(--ds-text-3);
  font-size: var(--ds-font-caption);
}

.ds-drawer__header p { margin-top: var(--ds-space-1); }

.ds-drawer__body {
  min-height: 0;
  padding: var(--ds-space-4) var(--ds-space-5);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-color: var(--ds-border-strong) transparent;
  scroll-padding-block: var(--ds-space-3);
}

.ds-drawer__section {
  min-inline-size: 0;
  padding: 0;
  margin: 0 0 var(--ds-space-5);
  border: 0;
}

.ds-drawer__section:last-child { margin-bottom: 0; }

.ds-drawer legend {
  width: 100%;
  box-sizing: border-box;
  padding: 0 0 var(--ds-space-1);
  border-bottom: 1px solid var(--ds-border);
  margin-bottom: var(--ds-space-2);
  font-size: var(--ds-font-heading);
  font-weight: 650;
}

.ds-drawer__presets,
.ds-drawer__modules {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--ds-space-gap) var(--ds-space-2);
}

.ds-drawer__row {
  display: grid;
  grid-template-columns: minmax(5em, 1fr) minmax(0, 2fr);
  align-items: center;
  gap: var(--ds-space-3);
  min-height: 44px;
}

.ds-drawer__row + .ds-drawer__row { margin-top: var(--ds-space-1); }

.ds-drawer__slider {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 7ch;
  gap: var(--ds-space-3);
  align-items: center;
}

.ds-drawer__slider input { width: 100%; }

.ds-drawer__value {
  color: var(--ds-text-2);
  text-align: right;
  font-family: var(--ds-font-mono);
}

.ds-drawer__module {
  display: flex;
  gap: var(--ds-space-2);
  align-items: center;
  min-height: 44px;
  padding-inline: var(--ds-space-2);
  border-radius: var(--ds-radius-control);
  cursor: pointer;
}

.ds-drawer input { margin: 0; }
.ds-drawer input[type='checkbox'] { inline-size: 16px; block-size: 16px; }
.ds-drawer input[type='range'] { min-height: 36px; }
.ds-drawer input[type='range'],
.ds-drawer input[type='checkbox'] { cursor: pointer; }

.ds-drawer button,
.ds-drawer select {
  min-height: 44px;
  padding: var(--ds-space-1) var(--ds-space-3);
  border: 1px solid var(--ds-border-strong);
  border-radius: var(--ds-radius-control);
  background: var(--ds-surface);
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.ds-drawer button { white-space: nowrap; }

.ds-drawer button[aria-pressed='true'] {
  border-color: var(--ds-accent);
  background: var(--ds-accent-soft);
  color: var(--ds-accent-strong);
  font-weight: 650;
}

.ds-drawer .ds-drawer__close {
  display: grid;
  flex: 0 0 44px;
  place-items: center;
  padding: 0;
  border-color: transparent;
}

.ds-drawer__close svg {
  width: 20px;
  height: 20px;
  stroke-width: var(--ds-icon-stroke);
}

.ds-drawer :is(button, input, select):focus-visible {
  outline: 2px solid var(--ds-accent);
  outline-offset: 2px;
}

@media (hover: hover) {
  .ds-drawer button:not([aria-pressed='true']):hover,
  .ds-drawer select:hover,
  .ds-drawer__module:hover { background: var(--ds-surface-hover); }
}

.ds-drawer[open] { animation: ds-drawer-enter var(--ds-motion-fast) var(--ds-ease-out); }
.ds-drawer button { transition: transform var(--ds-motion-fast) var(--ds-ease-out); }
.ds-drawer button:active { transform: scale(0.985); }

@keyframes ds-drawer-enter {
  from { transform: translateX(12px); opacity: 0; }
  to { transform: translateX(0); opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .ds-drawer[open] { animation: none; }
  .ds-drawer button { transition: none; }
  .ds-drawer button:active { transform: none; }
}
</style>
