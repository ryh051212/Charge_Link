<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fetchStationQrPack } from '../../sites/api/publicReflowApi.js'

const props = defineProps({
  station: { type: Object, required: true },
  bays: { type: Array, default: () => [] },
})
const emit = defineEmits(['close'])
const dialog = ref(null)
const sheet = ref(null)
const stickers = ref([])
const error = ref('')
const loaded = ref(0)
const retry = ref(0)
// 实况刷新会重建快照，仅枪号或站点变化时重新取码。
const bayCodes = computed(() => [...new Set(props.bays.map(bay => bay.bayCode || bay.no).filter(Boolean))].join(','))

watch([() => props.station.id, bayCodes, retry], async ([id, codes], _, onCleanup) => {
  const controller = new AbortController()
  const { signal } = controller
  onCleanup(() => controller.abort())
  stickers.value = []
  loaded.value = 0
  error.value = ''
  const bays = codes ? codes.split(',') : []
  try {
    const pack = await fetchStationQrPack(id, { bays, signal })
    if (signal.aborted) return
    const items = pack.items ?? [pack.guide, ...(pack.bays ?? [])]
    const byBay = new Map(items.map(item => [item.bay_id || '', item]))
    stickers.value = ['', ...bays].map(code => {
      const item = byBay.get(code)
      const svg = item?.svg ?? item?.qr_svg
      if (!svg) throw new Error('缺少二维码')
      return {
        label: code ? `枪位 ${code}` : '整站入口导视',
        // 始终以图片呈现后端 SVG，禁止把原始标记注入页面。
        src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
      }
    })
  } catch {
    if (!signal.aborted) error.value = '未能获取完整贴纸，请核对枪号和管理员登录状态后重试。'
  }
}, { immediate: true })

function exportHtml() {
  if (!sheet.value || error.value || loaded.value !== stickers.value.length) return
  // 复用预览中由 Vue 转义的站名与枪号；下载文件不依赖登录会话或外部资源。
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
    <title>一桩一码贴纸</title><style>
      @page { size: A4; margin: 10mm }
      body { margin: 0; font: 11pt/1.4 sans-serif; color: black; background: white }
      figure { display: inline-flex; flex-direction: column; align-items: center; vertical-align: top;
        width: 60mm; min-height: 62mm; box-sizing: border-box; margin: 1mm; padding: 3mm;
        border: .2mm dashed #999; break-inside: avoid; text-align: center; overflow-wrap: anywhere }
      img { width: 40mm; height: 40mm }
      figcaption { width: 100% }
      strong { display: block; font-size: 13pt }
    </style></head><body>${sheet.value.innerHTML}</body></html>`
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
  link.download = `${props.station.name}-一桩一码贴纸.html`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

onMounted(() => dialog.value.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>

<template>
  <dialog ref="dialog" class="qr-modal" aria-labelledby="qr-export-title" @keydown.stop @close="emit('close')" @click.self="dialog.close()">
    <header>
      <div>
        <h2 id="qr-export-title">一桩一码贴纸</h2>
        <p>{{ station.name }} · 整站导视 1 张，枪位 {{ Math.max(0, stickers.length - 1) }} 张</p>
      </div>
      <button type="button" class="ib-pill ghost" @click="dialog.close()">关闭</button>
    </header>
    <div v-if="error" class="qr-state" role="alert">
      {{ error }}
      <button class="ib-pill" type="button" @click="retry++">重试</button>
    </div>
    <div v-else-if="!stickers.length" class="qr-state" role="status">正在生成二维码…</div>
    <div v-else ref="sheet" class="qr-sheet">
      <figure v-for="sticker in stickers" :key="sticker.label">
        <img :src="sticker.src" :alt="`${sticker.label}二维码`" @load="loaded++" @error="error = '二维码无法显示，请重新生成。'">
        <figcaption>{{ station.name }}<strong>{{ sticker.label }}</strong></figcaption>
      </figure>
    </div>
    <footer>
      <p>打开导出的 HTML，按 Ctrl + P 打印 A4 贴纸。</p>
      <button type="button" class="ib-pill primary" :disabled="!!error || !stickers.length || loaded !== stickers.length" @click="exportHtml">
        导出可打印 HTML
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.qr-modal {
  width: min(760px, 92vw);
  max-height: calc(100vh - 64px);
  margin: auto;
  padding: 0;
  border: 1px solid var(--ib-border-strong);
  border-radius: var(--ib-radius-card);
  background: var(--ib-modal-surface);
  color: var(--ib-text-primary);
  box-shadow: 0 18px 48px var(--ib-modal-backdrop);
  font: 13px/1.5 var(--ib-font-sans);
}
.qr-modal[open] { display: flex; flex-direction: column; }
.qr-modal::backdrop { background: var(--ib-modal-backdrop, rgba(15, 23, 42, 0.52)); }
header, footer, .qr-state {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 20px;
}
h2 { margin: 0 0 4px; font-size: 16px; }
p { margin: 0; color: var(--ib-text-secondary); overflow-wrap: anywhere; }
.qr-modal button:disabled { opacity: 0.55; cursor: not-allowed; }
.qr-sheet {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  padding: 16px 20px;
  overflow: auto;
  overscroll-behavior: contain;
  border-block: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-subtle);
}
figure {
  margin: 0;
  padding: 12px;
  border: 1px dashed var(--ib-border-strong);
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-card);
  text-align: center;
  overflow-wrap: anywhere;
}
img { width: min(100%, 152px); aspect-ratio: 1; background: white; }
strong { display: block; margin-top: 2px; font-size: 15px; }
</style>
