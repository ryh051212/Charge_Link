import { computed, readonly, ref } from 'vue'

const STORAGE_KEY = 'chargelink_ds_tokens'

export const DS_TOKEN_CHOICES = {
  accent: { blue: '电光蓝', cyan: '青蓝', pine: '深松绿', graphite: '石墨' },
  surfaceTone: { cool: '冷白', paper: '暖纸白', night: '暗夜' },
  statusSaturation: { muted: '克制', standard: '标准', vivid: '醒目' },
  surfaceStyle: { flat: '发丝线扁平', layered: '轻底色分层', raised: '轻抬升' },
  shadowLevel: { none: '无阴影', subtle: '克制微影', soft: '柔和立体' },
}

export const DS_TOKEN_RANGES = {
  fontScale: { min: 0.92, max: 1.08, step: 0.01 },
  density: { min: 0.85, max: 1.15, step: 0.01 },
  radiusPreset: { min: 0.6, max: 1.35, step: 0.01 },
  iconStroke: { min: 1.4, max: 2, step: 0.01 },
}

export const DS_LAYOUT_RANGES = {
  midHeight: { min: 340, max: 760, step: 1 },
  splitPct: { min: 35, max: 75, step: 1 },
  feedHeight: { min: 200, max: 560, step: 1 },
}

export const DS_MODULES = { kpi: '概览指标', matrix: '站点矩阵', summary: '右侧摘要', feed: '移动端回传表' }

const DEFAULT_APPEARANCE = {
  accent: 'blue',
  surfaceTone: 'cool',
  statusSaturation: 'standard',
  surfaceStyle: 'flat',
  shadowLevel: 'subtle',
  fontScale: 1,
  density: 1,
  radiusPreset: 1,
  iconStroke: 1.65,
}
const DEFAULT_LAYOUT = { midHeight: 500, splitPct: 58, feedHeight: 300 }
const DEFAULT_MODULES = { kpi: true, matrix: true, summary: true, feed: true }

export const DS_PRESETS = [
  { id: 'professional', label: '默认专业蓝', appearance: DEFAULT_APPEARANCE },
  {
    id: 'night',
    label: '暗夜值班',
    appearance: { ...DEFAULT_APPEARANCE, accent: 'cyan', surfaceTone: 'night', surfaceStyle: 'layered' },
  },
  {
    id: 'dispatch',
    label: '高密调度',
    appearance: { ...DEFAULT_APPEARANCE, fontScale: 0.92, density: 0.85, radiusPreset: 0.6, iconStroke: 1.4 },
  },
  {
    id: 'paper',
    label: '暖纸极简',
    appearance: {
      ...DEFAULT_APPEARANCE, accent: 'pine', surfaceTone: 'paper', statusSaturation: 'muted',
      fontScale: 1.08, density: 1.15, radiusPreset: 1.35, surfaceStyle: 'layered', shadowLevel: 'none',
    },
  },
]

function readObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value
}

function normalizeSetting(key, value, fallback) {
  const choices = DS_TOKEN_CHOICES[key]
  if (choices) {
    if (typeof value === 'string' && Object.hasOwn(choices, value)) return value
    return fallback
  }

  const range = DS_TOKEN_RANGES[key]
  if (!Number.isFinite(value) || value < range.min || value > range.max) return fallback
  return Number(value.toFixed(2))
}

function normalizeLayout(value, fallback = DEFAULT_LAYOUT) {
  const source = readObject(value)
  const layout = { ...fallback }
  for (const [key, { min, max }] of Object.entries(DS_LAYOUT_RANGES)) {
    if (Number.isFinite(source[key])) {
      layout[key] = Math.max(min, Math.min(max, Math.round(source[key])))
    }
  }
  return layout
}

function normalizeSettings(value) {
  const source = readObject(value)
  const settings = { ...DEFAULT_APPEARANCE, modules: { ...DEFAULT_MODULES }, layout: normalizeLayout(source.layout) }
  for (const key of Object.keys(DEFAULT_APPEARANCE)) {
    settings[key] = normalizeSetting(key, source[key], settings[key])
  }
  const modules = readObject(source.modules)
  for (const key of Object.keys(DEFAULT_MODULES)) {
    if (typeof modules[key] === 'boolean') settings.modules[key] = modules[key]
  }
  return settings
}

export function useDesignSystemTokens() {
  const storageAvailable = ref(typeof window !== 'undefined')
  let saved
  if (storageAvailable.value) {
    try {
      saved = window.localStorage.getItem(STORAGE_KEY)
    } catch {
      storageAvailable.value = false
    }
  }
  try {
    saved = JSON.parse(saved ?? 'null')
  } catch {
    // 损坏的设置不妨碍打开面板，下次修改时会覆盖旧内容。
    saved = null
  }

  const settings = ref(normalizeSettings(saved))
  const activePreset = computed(() => DS_PRESETS.find(({ appearance }) => (
    Object.keys(appearance).every(key => appearance[key] === settings.value[key])
  ))?.id)
  const shellAttrs = computed(() => ({
    'data-ds-tone': settings.value.surfaceTone,
    'data-ds-accent': settings.value.accent,
    'data-ds-saturation': settings.value.statusSaturation,
    'data-ds-material': settings.value.surfaceStyle,
    'data-ds-shadow': settings.value.shadowLevel,
    style: {
      '--ds-font-scale': settings.value.fontScale,
      '--ds-density': settings.value.density,
      '--ds-radius-preset': settings.value.radiusPreset,
      '--ds-icon-stroke': settings.value.iconStroke,
      '--ds-mid-height': `${settings.value.layout.midHeight}px`,
      '--ds-split-pct': `${settings.value.layout.splitPct}%`,
      '--ds-feed-height': `${settings.value.layout.feedHeight}px`,
    },
  }))

  function storeSettings({ reset = false } = {}) {
    try {
      if (reset) window.localStorage.removeItem(STORAGE_KEY)
      else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings.value))
      storageAvailable.value = true
    } catch {
      // 浏览器拒绝存储或配额不足时，仍可在当前会话继续调优。
      storageAvailable.value = false
    }
  }

  function applyPreset(id) {
    const preset = DS_PRESETS.find(item => item.id === id)
    if (!preset) return
    // 外观预设保留模块显隐和面板尺寸。
    Object.assign(settings.value, preset.appearance)
    storeSettings()
  }

  function setToken(key, value) {
    if (!Object.hasOwn(DEFAULT_APPEARANCE, key)) return
    const nextValue = normalizeSetting(key, value, settings.value[key])
    if (nextValue === settings.value[key]) return
    settings.value[key] = nextValue
    storeSettings()
  }

  function setLayout(patch) {
    const current = settings.value.layout
    const next = normalizeLayout(patch, current)
    if (Object.keys(next).every(key => next[key] === current[key])) return
    settings.value.layout = next
    storeSettings()
  }

  function setModule(key, visible) {
    if (!Object.hasOwn(DEFAULT_MODULES, key) || typeof visible !== 'boolean') return
    if (settings.value.modules[key] === visible) return
    settings.value.modules[key] = visible
    storeSettings()
  }

  function reset() {
    settings.value = normalizeSettings()
    storeSettings({ reset: true })
  }

  return {
    settings: readonly(settings),
    storageAvailable: readonly(storageAvailable),
    activePreset,
    shellAttrs,
    applyPreset,
    setToken,
    setLayout,
    setModule,
    reset,
  }
}
