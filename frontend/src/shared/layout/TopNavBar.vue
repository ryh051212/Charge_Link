<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { formatAnalysisPeriodLabel } from '../../features/service/models/serviceNav.js'
import { MEASURE_TOOL_OPTIONS } from '../../features/map/models/mapMeasure.js'
import UserProfileCarrowModal from '../../features/auth/components/UserProfileCarrowModal.vue'
import { fetchUnreadErrorReportCount, openErrorReportEventStream } from '../../features/auth/api/errorReportsApi.js'

// 仿 Felt × Atlas 风格一体化悬浮磨砂顶部导航栏（48px 悬浮圆角 + 单色线框图标 + 悬停功能浮标 + 暗夜黑主题切换）：
// - 左区：Charge⚡Link 极简字标 + 三模块切换；
// - 中区：左置平铺「工作日/周末」与 4 节点拖拉时间滑轨 + 右置纯图标 Felt 空间测量下拉菜单（Pin / Line / Polygon / Circle）；
// - 右区：2D/3D 切换 + 复位全景 + Atlas 暗夜黑配色切换 + 模块专属操作（需求页重置为刷新图标按钮）+ 仿 Google 圆形登录头像与账号弹窗（退出账号收拢其内）。

const props = defineProps({
  activeTab: {
    type: String,
    required: true,
  },
  routeHash: {
    type: String,
    required: true,
  },
  dayType: {
    type: String,
    required: true,
  },
  timePeriod: {
    type: String,
    required: true,
  },
  settingsOpen: {
    type: Boolean,
    default: false,
  },
  navTabs: {
    type: Array,
    required: true,
  },
  dayTypeOptions: {
    type: Array,
    required: true,
  },
  timePeriodOptions: {
    type: Array,
    required: true,
  },
  roadScenario: {
    type: Object,
    default: null,
  },
  dataScopeLabel: {
    type: String,
    default: '情景估算',
  },
  dataScopeNote: {
    type: String,
    default: '',
  },
  refreshing: {
    type: Boolean,
    default: false,
  },
  siteIsDistrictAll: {
    type: Boolean,
    default: false,
  },
  sitePlanReady: {
    type: Boolean,
    default: false,
  },
  is3dMode: {
    type: Boolean,
    default: false,
  },
  darkTheme: {
    type: Boolean,
    default: false,
  },
  aiOpen: {
    type: Boolean,
    default: false,
  },
  activeMeasureTool: {
    type: String,
    default: '',
  },
  measureCount: {
    type: Number,
    default: 0,
  },
  authUser: {
    type: Object,
    default: null,
  },
  loggingOut: {
    type: Boolean,
    default: false,
  },
  profileWorkspace: {
    type: Object,
    default: null,
  },
  regions: {
    type: Array,
    default: () => [],
  },
  activeRegionId: {
    type: String,
    default: 'weidu',
  },
  liveMode: {
    type: Boolean,
    default: false,
  },
  liveClockText: {
    type: String,
    default: '',
  },
  liveTrafficVisible: {
    type: Boolean,
    default: false,
  },
  liveTrafficSummary: {
    type: String,
    default: '',
  },
})

const emit = defineEmits([
  'select-tab',
  'change-day-type',
  'change-time-period',
  'toggle-settings',
  'export-analysis',
  'reset-filters',
  'refresh-service',
  'toggle-site-index',
  'open-site-plans',
  'export-site-plan',
  'toggle-3d',
  'reset-view',
  'toggle-theme',
  'toggle-ai-panel',
  'select-measure-tool',
  'clear-measurements',
  'focus-report-location',
  'collab-live-event',
  'sse-status-change',
  'session-expired',
  'logout',
  'select-region',
  'open-region-compare',
  'toggle-live-mode',
  'toggle-live-traffic',
])

const isMonitoringTab = computed(() => props.activeTab === 'monitoring')
const isSitesTab = computed(() => props.activeTab === 'sites')
const isInboxTab = computed(() => props.activeTab === 'inbox')

const toolsMenuOpen = ref(false)
const toolsMenuRef = ref(null)
const regionMenuOpen = ref(false)
const regionMenuRef = ref(null)
const userMenuOpen = ref(false)

const activeRegionItem = computed(() => (
  props.regions.find(item => item.id === props.activeRegionId)
  || props.regions[0]
  || { id: props.activeRegionId || 'weidu', name: '魏都区', city: '许昌市', is_simulated: false }
))

const activeRegionLabel = computed(() => activeRegionItem.value.name || '魏都区')

function handleSelectRegion(regionId) {
  regionMenuOpen.value = false
  if (!regionId || regionId === props.activeRegionId) return
  emit('select-region', regionId)
}

function handleOpenRegionCompare() {
  regionMenuOpen.value = false
  emit('open-region-compare')
}
const userMenuRef = ref(null)
const profileModalOpen = ref(false)
const profileInitialNav = ref('analysis')
const unreadReportCount = ref(0)
const sseConnected = ref(false)
const liveReportEvent = ref(null)
const resettingSpin = ref(false)
let resetSpinTimer = null
let reportPollTimer = null
let reportPollController = null
let reportPollFailureStreak = 0
let closeReportStream = null

function scheduleNextReportPoll() {
  if (reportPollTimer !== null) {
    window.clearTimeout(reportPollTimer)
    reportPollTimer = null
  }
  if (!props.authUser) return
  // 连续失败时按 8s → 16s → 32s → 60s 退避，避免 503/断网刷屏
  const delayMs = Math.min(60000, 8000 * (2 ** Math.min(reportPollFailureStreak, 3)))
  reportPollTimer = window.setTimeout(() => {
    reportPollTimer = null
    if (!sseConnected.value) {
      void pollUnreadErrorReports()
    } else {
      scheduleNextReportPoll()
    }
  }, delayMs)
}

async function pollUnreadErrorReports() {
  if (!props.authUser) return
  if (document.hidden) {
    scheduleNextReportPoll()
    return
  }
  reportPollController?.abort()
  const controller = new AbortController()
  reportPollController = controller
  try {
    const count = await fetchUnreadErrorReportCount({ signal: controller.signal })
    if (!controller.signal.aborted) {
      reportPollFailureStreak = 0
      // 工作台打开期间以弹窗与 SSE 为准，避免迟到轮询回弹已读状态
      if (!profileModalOpen.value) {
        unreadReportCount.value = count
      }
      scheduleNextReportPoll()
    }
  } catch (err) {
    if (controller.signal.aborted) return
    if (err?.status === 401) {
      stopReportPolling()
      emit('session-expired')
      return
    }
    reportPollFailureStreak += 1
    scheduleNextReportPoll()
  }
}

function startReportPolling() {
  stopReportPolling()
  if (!props.authUser) {
    unreadReportCount.value = 0
    return
  }
  reportPollFailureStreak = 0
  void pollUnreadErrorReports()
  closeReportStream = openErrorReportEventStream({
    onOpen: () => {
      sseConnected.value = true
      emit('sse-status-change', true)
      reportPollFailureStreak = 0
    },
    onError: () => {
      sseConnected.value = false
      emit('sse-status-change', false)
    },
    onEvent: (name, payload, eventId) => {
      if (typeof payload?.unread_count === 'number') {
        unreadReportCount.value = payload.unread_count
      } else if (name === 'fault.created') {
        unreadReportCount.value += 1
      }
      const evtObj = { name, payload, eventId, seq: Date.now() + Math.random() }
      liveReportEvent.value = evtObj
      emit('collab-live-event', evtObj)
    },
  })
}

function stopReportPolling() {
  if (reportPollTimer !== null) {
    window.clearTimeout(reportPollTimer)
    reportPollTimer = null
  }
  reportPollController?.abort()
  reportPollController = null
  closeReportStream?.()
  closeReportStream = null
  sseConnected.value = false
  emit('sse-status-change', false)
  reportPollFailureStreak = 0
}

function handleVisibilityChange() {
  if (!document.hidden && props.authUser) {
    reportPollFailureStreak = 0
    void pollUnreadErrorReports()
  }
}

watch(() => props.authUser?.username || '', () => {
  startReportPolling()
})

watch(() => props.activeTab, () => {
  toolsMenuOpen.value = false
  userMenuOpen.value = false
})

const userInitial = computed(() => {
  const name = String(props.authUser?.username || 'A').trim()
  return (name.slice(0, 1) || 'A').toUpperCase()
})

const sessionExpiryLabel = computed(() => {
  const raw = props.authUser?.expires_at
  if (!raw) return 'HttpOnly Cookie 会话已生效'
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return 'HttpOnly Cookie 会话已生效'
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `会话有效至 ${hh}:${mm}`
})

const activeMeasureMeta = computed(() => (
  MEASURE_TOOL_OPTIONS.find(tool => tool.id === props.activeMeasureTool) || null
))

const activeTimeIndex = computed(() => {
  const idx = props.timePeriodOptions.findIndex(option => option.value === props.timePeriod)
  return idx >= 0 ? idx : 0
})

const sliderProgressPercent = computed(() => {
  const maxIndex = Math.max(1, props.timePeriodOptions.length - 1)
  return (activeTimeIndex.value / maxIndex) * 100
})

function selectDayType(value) {
  if (value !== props.dayType) {
    emit('change-day-type', value)
  }
}

function handleTimeSliderInput(event) {
  const idx = Number(event.target.value)
  const matched = props.timePeriodOptions[idx]
  if (matched && matched.value !== props.timePeriod) {
    emit('change-time-period', matched.value)
  }
}

function selectTimePeriod(value) {
  if (value !== props.timePeriod) {
    emit('change-time-period', value)
  }
}
function switchWeekendNight() {
  selectDayType('weekend')
  selectTimePeriod('night')
}
function getTimeNodeLabel(option) {
  if (!isSitesTab.value && !isMonitoringTab.value) return option.label
  return formatAnalysisPeriodLabel(option.value, option.label, props.timePeriod === option.value)
}

function toggleToolsMenu() {
  toolsMenuOpen.value = !toolsMenuOpen.value
  if (toolsMenuOpen.value) {
    userMenuOpen.value = false
  }
}

function toggleUserMenu() {
  userMenuOpen.value = !userMenuOpen.value
  if (userMenuOpen.value) {
    toolsMenuOpen.value = false
  }
}

function handleOpenProfileMore(initialNav = 'analysis') {
  toolsMenuOpen.value = false
  userMenuOpen.value = false
  profileInitialNav.value = initialNav
  profileModalOpen.value = true
}

function handleLogoutClick() {
  if (props.loggingOut) return
  userMenuOpen.value = false
  emit('logout')
}

function handleResetClick() {
  resettingSpin.value = true
  if (resetSpinTimer !== null) {
    window.clearTimeout(resetSpinTimer)
  }
  resetSpinTimer = window.setTimeout(() => {
    resettingSpin.value = false
    resetSpinTimer = null
  }, 420)
  emit('reset-filters')
}

function handleChooseMeasureTool(toolId) {
  toolsMenuOpen.value = false
  const nextTool = props.activeMeasureTool === toolId ? '' : toolId
  emit('select-measure-tool', nextTool)
}

function handleClearAllMeasurements() {
  toolsMenuOpen.value = false
  emit('clear-measurements')
}

function handleExitMeasureTool() {
  toolsMenuOpen.value = false
  emit('select-measure-tool', '')
}

function handleDocClick(event) {
  if (regionMenuOpen.value && regionMenuRef.value && !regionMenuRef.value.contains(event.target)) {
    regionMenuOpen.value = false
  }
  if (toolsMenuOpen.value && toolsMenuRef.value && !toolsMenuRef.value.contains(event.target)) {
    toolsMenuOpen.value = false
  }
  if (userMenuOpen.value && userMenuRef.value && !userMenuRef.value.contains(event.target)) {
    userMenuOpen.value = false
  }
}

function handleDocKeydown(event) {
  if (profileModalOpen.value || props.activeTab === 'inbox') return
  if (event.key === 'Escape') {
    if (regionMenuOpen.value || toolsMenuOpen.value || userMenuOpen.value) {
      regionMenuOpen.value = false
      toolsMenuOpen.value = false
      userMenuOpen.value = false
      event.preventDefault()
      event.stopPropagation()
    }
    return
  }
  // 任意模态对话框打开时不触发底层地图测量快捷键，避免穿透操控主图或误退出 3D
  if (typeof document !== 'undefined' && document.querySelector('[role="dialog"][aria-modal="true"]')) {
    return
  }
  // 忽略输入框内的快捷键按键，避免打断搜索检索
  const tag = event.target?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.metaKey || event.ctrlKey || event.altKey) {
    return
  }
  const key = String(event.key || '').toUpperCase()
  const matchedTool = MEASURE_TOOL_OPTIONS.find(tool => tool.shortcut === key)
  if (matchedTool) {
    toolsMenuOpen.value = false
    userMenuOpen.value = false
    const nextTool = props.activeMeasureTool === matchedTool.id ? '' : matchedTool.id
    emit('select-measure-tool', nextTool)
  }
}

onMounted(() => {
  document.addEventListener('click', handleDocClick)
  document.addEventListener('keydown', handleDocKeydown)
  document.addEventListener('visibilitychange', handleVisibilityChange)
  startReportPolling()
})

onBeforeUnmount(() => {
  document.removeEventListener('click', handleDocClick)
  document.removeEventListener('keydown', handleDocKeydown)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  stopReportPolling()
  if (resetSpinTimer !== null) {
    window.clearTimeout(resetSpinTimer)
    resetSpinTimer = null
  }
})
</script>

<template>
  <div class="top-navbar">
    <!-- 左区：极简 Charge⚡Link 品牌字标（三模块切换已收拢至左侧固定侧边栏） -->
    <div class="nav-left">
      <a
        class="brand-block"
        :href="props.routeHash"
        aria-label="ChargeLink 首页"
        @click.prevent="emit('select-tab', 'sites')"
      >
        <span class="brand-wordmark">
          <span class="brand-charge">Charge</span><svg
            class="brand-bolt"
            viewBox="0 0 14 18"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M8.6 1.2 2.4 9.8h4.2L5.4 16.8l6.2-8.6H7.4L8.6 1.2Z"
              fill="currentColor"
            />
          </svg><span class="brand-link">Link</span>
        </span>
      </a>

      <!-- 研究区切换胶囊与跨区迁移对比入口 -->
      <div ref="regionMenuRef" class="region-switcher">
        <button
          type="button"
          class="region-pill-btn"
          :class="{ 'is-open': regionMenuOpen, 'is-demo': activeRegionItem.is_simulated }"
          :aria-expanded="regionMenuOpen"
          aria-label="切换研究区或查看跨区对比"
          @click="regionMenuOpen = !regionMenuOpen"
        >
          <svg class="region-pin-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M8 1.8a4.4 4.4 0 0 1 4.4 4.4c0 3-4.4 8-4.4 8S3.6 9.2 3.6 6.2A4.4 4.4 0 0 1 8 1.8Z" stroke="currentColor" stroke-width="1.35" />
            <circle cx="8" cy="6.2" r="1.4" fill="currentColor" />
          </svg>
          <span class="region-pill-text">{{ activeRegionLabel }}</span>
          <svg class="region-caret-ico" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="m3 4.5 3 3 3-3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <div v-if="regionMenuOpen" class="region-dropdown" role="menu">
          <div class="region-dropdown-head">切换分析研究区</div>
          <button
            v-for="reg in (props.regions.length ? props.regions : [activeRegionItem])"
            :key="reg.id"
            type="button"
            role="menuitemradio"
            class="region-option"
            :class="{ 'is-active': reg.id === props.activeRegionId }"
            :aria-checked="reg.id === props.activeRegionId"
            @click="handleSelectRegion(reg.id)"
          >
            <div class="region-option-main">
              <span class="region-option-name">{{ reg.name }}</span>
              <span class="region-option-city">{{ reg.city }} {{ reg.district }}</span>
            </div>
            <span class="region-option-tag" :class="reg.is_simulated ? 'is-sim' : 'is-base'">
              {{ reg.is_simulated ? '示范区' : '基准' }}
            </span>
          </button>

          <div class="region-dropdown-divider"></div>
          <button
            type="button"
            role="menuitem"
            class="region-compare-entry"
            @click="handleOpenRegionCompare"
          >
            <span>跨区迁移对比…</span>
            <span class="region-compare-sub">覆盖率与选址增益</span>
          </button>
        </div>
      </div>
    </div>

    <!-- 中区：左置平铺「实时模式 + 实时路况 + 工作日/周末 + 4 节点拖拉时间滑条」 + 右置 Felt 空间测量下拉菜单 -->
    <div class="nav-center" aria-label="研究时段与空间测量工具">
      <!-- 0. 实时北京时间联动 + 高德实时路况双开关 -->
      <div class="live-controls-group">
        <div class="felt-tip-host">
          <button
            type="button"
            class="live-pill-btn"
            :class="{ 'is-active': props.liveMode }"
            :aria-pressed="props.liveMode"
            aria-label="切换实时北京时间动态模式"
            @click="emit('toggle-live-mode')"
          >
            <span class="live-pill-dot" aria-hidden="true"></span>
            <span>{{ props.liveMode && props.liveClockText ? `实时 ${props.liveClockText}` : '实时' }}</span>
          </button>
          <div class="felt-hover-tip" role="tooltip">
            <strong>{{ props.liveMode ? '正在按真实北京时间实时运行' : '开启真实时钟实时动态模式' }}</strong>
            <span>自动对齐北京时间日型与时段，单站逐枪功率/SOC 持续动态推演，并叠加真实手机端 SSE 封枪</span>
          </div>
        </div>

        <div class="felt-tip-host">
          <button
            type="button"
            class="live-pill-btn is-traffic"
            :class="{ 'is-active': props.liveTrafficVisible }"
            :aria-pressed="props.liveTrafficVisible"
            aria-label="切换高德实时路况图层"
            @click="emit('toggle-live-traffic')"
          >
            <span>实时路况</span>
          </button>
          <div class="felt-hover-tip" role="tooltip">
            <strong>高德官方实时交通路况</strong>
            <span>{{ props.liveTrafficSummary || '叠加高德实时拥堵红黄绿瓦片，每 3 分钟自动刷新' }}</span>
          </div>
        </div>
      </div>

      <!-- 1. 左侧平铺时间条件：日型切换 + 4 节点拖拉时间滑轨 -->
      <div class="day-capsule" role="radiogroup" aria-label="日型选择">
        <button
          v-for="option in props.dayTypeOptions"
          :key="option.value"
          type="button"
          role="radio"
          class="day-capsule-half"
          :class="props.dayType === option.value ? 'is-raised' : 'is-sunken'"
          :aria-checked="props.dayType === option.value"
          @click="selectDayType(option.value)"
        >
          {{ option.label }}
        </button>
      </div>

      <div
        class="time-slider-control"
        :class="{ 'is-monitoring': isMonitoringTab, 'is-sites': isSitesTab }"
        role="group"
        aria-label="一天时段拖拉滑动条"
      >
        <div class="time-track-box">
          <div class="time-track-rail" aria-hidden="true">
            <div
              class="time-track-fill"
              :style="{ width: `${sliderProgressPercent}%` }"
            ></div>
            <span
              v-for="(option, index) in props.timePeriodOptions"
              :key="option.value"
              class="time-track-tick"
              :class="{
                'is-active': index === activeTimeIndex,
                'is-passed': index < activeTimeIndex,
              }"
              :style="{
                left: `${props.timePeriodOptions.length > 1 ? (index / (props.timePeriodOptions.length - 1)) * 100 : 0}%`,
              }"
            ></span>
          </div>

          <input
            type="range"
            class="time-range-input"
            aria-label="时段拖拉选择"
            :min="0"
            :max="Math.max(0, props.timePeriodOptions.length - 1)"
            :step="1"
            :value="activeTimeIndex"
            @input="handleTimeSliderInput"
          />
  
        </div>
        
        
        <div class="time-nodes">
          <button
            v-for="option in props.timePeriodOptions"
            :key="option.value"
            type="button"
            class="time-node-btn"
            :class="{ 'is-active': props.timePeriod === option.value }"
            :aria-pressed="props.timePeriod === option.value"
            @click="selectTimePeriod(option.value)"
          >
            <span>{{ getTimeNodeLabel(option) }}</span>
          </button>

        </div>
        
      </div>
      
      
      <span
      
        v-if="isMonitoringTab && props.roadScenario"
        class="road-scenario-pill"
        :class="`is-${props.roadScenario.tone}`"
        :title="props.roadScenario.note"
      >
        <span class="road-scenario-dot" aria-hidden="true"></span>
        <span>{{ props.roadScenario.label }}</span>
        
      </span>
    </div>
    

    <!-- 右区：单色图标工具 + Atlas 黑色系配色切换（固定位于主操作左侧） + 主操作按钮 -->
    <div class="nav-right">
      <!-- 2D / 3D 顶栏同步快捷按钮 -->
      <div class="felt-tip-host is-right">
        <button
          type="button"
          class="felt-icon-btn"
          :class="{ 'is-active': props.is3dMode }"
          :aria-pressed="props.is3dMode"
          aria-label="切换 2D 或 3D 城市视图"
          @click="emit('toggle-3d')"
        >
          <svg class="felt-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path d="M9 2.3 15 5.8v6.4L9 15.7 3 12.2V5.8L9 2.3Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" />
            <path d="M3 5.8 9 9.2l6-3.4M9 9.2v6.5" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
          </svg>
        </button>
        <div class="felt-hover-tip" role="tooltip">
          <strong>{{ props.is3dMode ? '切回 2D 平面地图' : '切换 3D 城市实景模型' }}</strong>
          <span>{{ props.is3dMode ? '当前为 3D 城市沙盘，点击同步坐标返回高德 2D' : '查看城市建筑和情景充电状态' }}</span>
        </div>
      </div>

      <!-- 复位魏都区全景 -->
      <div class="felt-tip-host is-right">
        <button
          type="button"
          class="felt-icon-btn"
          :aria-label="`复位${activeRegionLabel}全景视角`"
          @click="emit('reset-view')"
        >
          <svg class="felt-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <circle cx="9" cy="9" r="6.2" stroke="currentColor" stroke-width="1.4" />
            <ellipse cx="9" cy="9" rx="2.9" ry="6.2" stroke="currentColor" stroke-width="1.25" />
            <path d="M3 6.8h12M3 11.2h12" stroke="currentColor" stroke-width="1.2" />
          </svg>
        </button>
        <div class="felt-hover-tip" role="tooltip">
          <strong>复位{{ activeRegionLabel }}全景</strong>
          <span>重置地图居中并贴合当前研究区边界</span>
        </div>
      </div>

      <span class="felt-divider" aria-hidden="true"></span>

      <!-- AI 地图助手开关 -->
      <div class="felt-tip-host is-right" :class="{ 'is-popover-open': props.aiOpen }">
        <button
          type="button"
          class="felt-icon-btn"
          :class="{ 'is-active': props.aiOpen }"
          :aria-pressed="props.aiOpen"
          aria-label="打开或关闭 AI 地图助手"
          @click="emit('toggle-ai-panel')"
        >
          <svg class="felt-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path
              d="M9 2.4 10.6 6.4 14.6 8 10.6 9.6 9 13.6 7.4 9.6 3.4 8 7.4 6.4 9 2.4Z"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linejoin="round"
            />
            <circle cx="14.2" cy="13.8" r="1.2" fill="currentColor" />
          </svg>
        </button>
        <div class="felt-hover-tip" role="tooltip">
          <strong>AI 地图助手</strong>
          <span>输入“飞到许昌学院”快速定位或咨询规划问题</span>
        </div>
      </div>

      <!-- 配色主题切换按钮（固定位于重置/主操作左侧：仿 Atlas 黑曜石深色系 ⇄ 纯净浅色系） -->
      <div class="felt-tip-host is-right">
        <button
          type="button"
          class="felt-icon-btn is-theme-toggle"
          :class="{ 'is-dark-active': props.darkTheme }"
          :aria-pressed="props.darkTheme"
          :aria-label="props.darkTheme ? '切换为浅色主题' : '切换为 Atlas 黑色系主题'"
          @click="emit('toggle-theme')"
        >
          <svg v-if="props.darkTheme" class="felt-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <circle cx="9" cy="9" r="3.4" stroke="currentColor" stroke-width="1.45" />
            <path
              d="M9 2.2v1.6M9 14.2v1.6M2.2 9h1.6M14.2 9h1.6M4.2 4.2l1.1 1.1M12.7 12.7l1.1 1.1M13.8 4.2l-1.1 1.1M5.3 12.7l-1.1 1.1"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
            />
          </svg>
          <svg v-else class="felt-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path
              d="M14.4 10.6A5.8 5.8 0 0 1 7.4 3.6a5.8 5.8 0 1 0 7 7Z"
              stroke="currentColor"
              stroke-width="1.45"
              stroke-linejoin="round"
            />
          </svg>
        </button>
        <div class="felt-hover-tip" role="tooltip">
          <strong>{{ props.darkTheme ? '切回纯净浅色系' : '切换 Atlas 暗夜黑配色' }}</strong>
          <span>{{ props.darkTheme ? '当前：Atlas 暗夜黑，点击恢复 Felt 纯白界面与素雅地图' : '开启国外 Atlas 风格黑曜石深色面板与暗黑 2D/3D 底图' }}</span>
        </div>
      </div>

      <!-- 按当前模块展示右侧专属主操作按钮 -->
      <template v-if="isMonitoringTab">
        <div class="felt-tip-host is-right">
          <button
            type="button"
            class="felt-icon-btn"
            aria-label="刷新服务监控数据"
            :disabled="props.refreshing"
            @click="emit('refresh-service')"
          >
            <svg
              class="felt-ico refresh-icon"
              :class="{ 'is-spinning': props.refreshing }"
              viewBox="0 0 18 18"
              fill="none"
              aria-hidden="true"
            >
              <path d="M14.6 9a5.6 5.6 0 1 1-1.5-3.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
              <path d="M14.8 3.2v2.9h-2.9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          <div class="felt-hover-tip" role="tooltip">
            <strong>刷新服务监控数据</strong>
            <span>重新加载当前情景的站点资料、路况与服务区</span>
          </div>
        </div>

        <div class="felt-tip-host is-right">
          <span class="felt-outline-pill">{{ props.dataScopeLabel }}</span>
          <div class="felt-hover-tip" role="tooltip">
            <strong>当前数据口径</strong>
            <span>{{ props.dataScopeNote || '按日型与时段查看情景估算' }}</span>
          </div>
        </div>
      </template>

      <template v-else-if="isInboxTab">
        <div class="felt-tip-host is-right">
          <button
            type="button"
            class="felt-icon-btn"
            aria-label="同步最新站点与移动端回传数据"
            :disabled="props.refreshing"
            @click="emit('refresh-service')"
          >
            <svg
              class="felt-ico refresh-icon"
              :class="{ 'is-spinning': props.refreshing }"
              viewBox="0 0 18 18"
              fill="none"
              aria-hidden="true"
            >
              <path d="M14.6 9a5.6 5.6 0 1 1-1.5-3.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
              <path d="M14.8 3.2v2.9h-2.9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          <div class="felt-hover-tip" role="tooltip">
            <strong>同步移动端回传</strong>
            <span>刷新实时报错单、预约锁桩与现场勘察照片</span>
          </div>
        </div>
      </template>

      <template v-else-if="!isSitesTab">
        <div class="felt-tip-host is-right">
          <button
            type="button"
            class="felt-icon-btn"
            aria-label="重置全部筛选与测量"
            @click="handleResetClick"
          >
            <svg
              class="felt-ico refresh-icon"
              :class="{ 'is-spinning': resettingSpin }"
              viewBox="0 0 18 18"
              fill="none"
              aria-hidden="true"
            >
              <path d="M14.6 9a5.6 5.6 0 1 1-1.5-3.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
              <path d="M14.8 3.2v2.9h-2.9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          <div class="felt-hover-tip" role="tooltip">
            <strong>重置全部筛选</strong>
            <span>恢复默认工作日·上午情景，并清除选中网格与测量结果</span>
          </div>
        </div>
      </template>

      <!-- 报错单顶栏快捷方式 + 仿 Google 风格已登录用户头像 -->
      <template v-if="props.authUser">
        <div class="felt-tip-host is-right">
          <button
            type="button"
            class="felt-report-btn"
            :class="{
              'is-active': profileModalOpen && profileInitialNav === 'reports',
              'has-unread': unreadReportCount > 0,
            }"
            :aria-label="unreadReportCount > 0 ? `报错单（有 ${unreadReportCount} 条未读）` : '查看提交的报错单'"
            @click="handleOpenProfileMore('reports')"
          >
            <svg class="btn-icon" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="M9 3.2 15.2 14H2.8L9 3.2Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" />
              <path d="M9 7.2v3.1M9 12.2h.01" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
            </svg>
            <span>报错单</span>
            <span v-if="unreadReportCount > 0" class="felt-report-badge">{{ unreadReportCount }}</span>
          </button>
          <div class="felt-hover-tip" role="tooltip">
            <strong>{{ unreadReportCount > 0 ? `有 ${unreadReportCount} 条未读报错单` : '报错单快捷入口' }}</strong>
            <span>点击直接查看已提交的报错单</span>
          </div>
        </div>

        <span class="felt-divider" aria-hidden="true"></span>
        <div
          ref="userMenuRef"
          class="google-user-wrap felt-tip-host is-right"
          :class="{ 'is-popover-open': userMenuOpen }"
        >
          <button
            type="button"
            class="google-avatar-btn"
            :class="{ 'is-open': userMenuOpen }"
            :aria-expanded="userMenuOpen"
            aria-haspopup="dialog"
            :aria-label="`账号菜单：${props.authUser.username}`"
            @click="toggleUserMenu"
          >
            <span class="google-avatar-circle">{{ userInitial }}</span>
          </button>

          <div class="felt-hover-tip" role="tooltip">
            <strong>ChargeLink 账号</strong>
            <span>{{ props.authUser.username }} · 点击查看账号与退出登录</span>
          </div>

          <div
            v-if="userMenuOpen"
            class="google-account-card"
            role="dialog"
            aria-label="当前登录账号信息"
          >
            <div class="gac-top-bar">
              <span class="gac-identity">{{ props.authUser.username }} · ChargeLink</span>
              <button
                type="button"
                class="gac-close-btn"
                aria-label="关闭账号面板"
                @click="userMenuOpen = false"
              >
                <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                </svg>
              </button>
            </div>

            <div class="gac-profile">
              <div class="gac-avatar-lg" aria-hidden="true">
                <span>{{ userInitial }}</span>
                <span class="gac-online-dot"></span>
              </div>
              <strong class="gac-greeting">你好，{{ props.authUser.username }}！</strong>
              <span class="gac-session-meta">{{ sessionExpiryLabel }}</span>
            </div>

            <div class="gac-action-sheet">
              <button
                type="button"
                class="gac-more-btn"
                @click="handleOpenProfileMore('analysis')"
              >
                <svg class="gac-signout-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                  <rect x="2.6" y="3.2" width="12.8" height="11.6" rx="2.4" stroke="currentColor" stroke-width="1.45" />
                  <path d="M6.6 3.2v11.6M9.4 7h3.4M9.4 10.6h3.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
                </svg>
                <span>查看更多</span>
              </button>

              <div class="gac-action-divider" aria-hidden="true"></div>

              <button
                type="button"
                class="gac-signout-btn"
                :disabled="props.loggingOut"
                @click="handleLogoutClick"
              >
                <svg class="gac-signout-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                  <path d="M7.5 3.2H4.8A1.8 1.8 0 0 0 3 5v8a1.8 1.8 0 0 0 1.8 1.8h2.7" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
                  <path d="M11.6 12.2 14.8 9l-3.2-3.2M14.5 9H7.2" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
                <span>{{ props.loggingOut ? '正在退出账号…' : '退出账号' }}</span>
              </button>
            </div>
          </div>
        </div>
      </template>
    </div>

    <!-- 点击顶栏「报错单」或头像弹窗内「查看更多」后展开的个人工作台大面板 -->
    <UserProfileCarrowModal
      :open="profileModalOpen"
      :auth-user="props.authUser"
      :session-expiry-label="sessionExpiryLabel"
      :workspace="props.profileWorkspace"
      :initial-nav="profileInitialNav"
      :unread-report-count="unreadReportCount"
      :sse-connected="sseConnected"
      :live-report-event="liveReportEvent"
      :regions="props.regions"
      :active-region-id="props.activeRegionId"
      @unread-count-change="cnt => { unreadReportCount = cnt }"
      @focus-report-location="payload => emit('focus-report-location', payload)"
      @collab-event="evt => emit('collab-live-event', evt)"
      @open-plans-library="() => { profileModalOpen = false; emit('open-site-plans') }"
      @close="() => { profileModalOpen = false; emit('collab-live-event', { name: 'collab.refresh', payload: {} }) }"
    />
  </div>
</template>

<style scoped>
/* ==================== Felt × Atlas 一体化悬浮磨砂玻璃导航栏 ==================== */
.top-navbar {
  position: fixed;
  top: 5px;
  left: 14px;
  right: 14px;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 48px;
  padding: 0 12px 0 14px;
  border-radius: 14px;
  background: var(--felt-surface-strong, rgba(244, 245, 248, 0.88));
  border: 1px solid var(--felt-border, rgba(24, 24, 27, 0.095));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(145%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(145%));
  box-shadow: var(--felt-shadow);
  transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
}

.felt-divider {
  width: 1px;
  height: 20px;
  background: var(--border-hairline, rgba(24, 24, 27, 0.1));
  flex-shrink: 0;
}

/* ==================== 悬停功能说明浮标（Felt Hover Tooltip） ==================== */
.felt-tip-host {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.felt-hover-tip {
  position: absolute;
  top: calc(100% + 9px);
  left: 50%;
  transform: translate(-50%, -4px);
  z-index: 70;
  width: max-content;
  max-width: 248px;
  padding: 7px 10px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(17, 24, 39, 0.96);
  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.28);
  display: flex;
  flex-direction: column;
  gap: 2px;
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  transition: opacity 0.14s ease 0.12s, transform 0.14s ease 0.12s, visibility 0.14s ease 0.12s;
}

.felt-tip-host.is-right .felt-hover-tip {
  left: auto;
  right: 0;
  transform: translateY(-4px);
}

.felt-tip-host.is-popover-open > .felt-hover-tip {
  display: none !important;
}

.felt-tip-host:not(.is-popover-open):hover > .felt-hover-tip {
  opacity: 1;
  visibility: visible;
  transform: translate(-50%, 0);
}

.felt-tip-host.is-right:not(.is-popover-open):hover > .felt-hover-tip {
  transform: translateY(0);
}

.felt-hover-tip strong {
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.3;
  color: #f9fafb;
  white-space: nowrap;
}

.felt-hover-tip span {
  font-size: 10.5px;
  font-weight: 400;
  line-height: 1.4;
  color: #cbd5e1;
}

/* ==================== 左区：品牌与三模块单色图标页签 ==================== */
.nav-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-shrink: 0;
}

.brand-block {
  display: inline-flex;
  align-items: center;
  padding: 4px 2px;
  text-decoration: none;
  flex-shrink: 0;
}

.brand-wordmark {
  display: inline-flex;
  align-items: center;
  font-family: var(--font-display);
  font-size: 15.5px;
  line-height: 1;
  letter-spacing: -0.028em;
  user-select: none;
}

.brand-charge {
  font-weight: 800;
  color: #111827;
}

.brand-bolt {
  width: 10.5px;
  height: 14px;
  margin: 0 1.5px;
  color: #2563eb;
  flex-shrink: 0;
  transform: translateY(0.5px);
}

.brand-link {
  font-weight: 500;
  color: #6b7280;
}

/* ==================== 中区：Felt 测量下拉 + 点击展开式时间情景 ==================== */
.nav-center {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-width: 0;
}

.felt-tools-wrap {
  position: relative;
  flex-shrink: 0;
}

.felt-tool-trigger {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 28px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary, #18181b);
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.felt-tool-trigger:hover,
.felt-tool-trigger.is-open {
  background: rgba(24, 24, 27, 0.06);
}

.felt-tool-trigger.is-measuring {
  background: #fce7f3;
  border-color: #f9a8d4;
  color: #be185d;
}

.felt-active-tool-tag {
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}

.felt-ico {
  width: 17px;
  height: 17px;
  flex-shrink: 0;
}

.felt-caret {
  width: 11px;
  height: 11px;
  color: #6b7280;
}

/* 仿 Felt 图 3 与最新截图的纯白分组测量下拉菜单 */
.felt-dropdown-menu {
  position: absolute;
  top: calc(100% + 7px);
  left: 0;
  z-index: 60;
  width: 192px;
  padding: 6px 0;
  border: 1px solid var(--border-hairline, #e2e4e8);
  border-radius: 12px;
  background: var(--surface-card, #f7f8fa);
  box-shadow: var(--shadow-popover);
  display: flex;
  flex-direction: column;
}

.fdm-section-label {
  padding: 6px 14px 5px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: #6b7280;
  text-transform: uppercase;
}

.fdm-item {
  width: 100%;
  height: 36px;
  padding: 0 14px;
  border: none;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 500;
  color: #111827;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.fdm-item:hover:not(:disabled) {
  background: #fce7f3;
}

.fdm-item.is-selected {
  background: #fce7f3;
  color: #9d174d;
  font-weight: 600;
}

.fdm-item.is-disabled,
.fdm-item:disabled {
  opacity: 0.42;
  cursor: default;
}

.fdm-left {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.fdm-item-text {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
}

.fdm-label {
  white-space: nowrap;
}

.fdm-sub {
  font-size: 11px;
  font-weight: 400;
  color: #9ca3af;
}

.fdm-ico {
  width: 15.5px;
  height: 15.5px;
  color: currentColor;
  flex-shrink: 0;
}

.fdm-kbd {
  font-size: 11px;
  font-weight: 600;
  color: #9ca3af;
  font-variant-numeric: tabular-nums;
}

.fdm-kbd.is-active {
  color: #be185d;
}

.fdm-sep {
  height: 1px;
  margin: 5px 12px;
  background: #f1f5f9;
}

/* ==================== 中区平铺时间滑轨与日型胶囊 ==================== */
.time-slider-control {
  display: flex;
  flex-direction: column;
  gap: 1px;
  width: 236px;
  flex-shrink: 0;
}

.time-slider-control.is-monitoring {
  width: 256px;
}

.time-slider-control.is-sites {
  width: 274px;
}

.time-track-box {
  position: relative;
  height: 14px;
  margin: 0 14px;
}

.time-track-rail {
  position: absolute;
  top: 50%;
  left: 0;
  right: 0;
  height: 2.5px;
  border-radius: 999px;
  background: var(--border-strong, rgba(24, 24, 27, 0.14));
  transform: translateY(-50%);
}

.time-track-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  border-radius: 999px;
  background: var(--accent, #2563eb);
  transition: width 0.16s ease;
}

.time-track-tick {
  position: absolute;
  top: 50%;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--surface-card, #ffffff);
  border: 1.5px solid var(--border-strong, #a1a1aa);
  transform: translate(-50%, -50%);
  transition: border-color 0.16s ease, background-color 0.16s ease, transform 0.16s ease;
}

.time-track-tick.is-passed {
  border-color: var(--accent, #2563eb);
  background: var(--accent, #2563eb);
}

.time-track-tick.is-active {
  width: 10px;
  height: 10px;
  border: 2.5px solid var(--accent, #2563eb);
  background: var(--surface-card, #ffffff);
  box-shadow: 0 0 0 3px var(--accent-soft, rgba(37, 99, 235, 0.18));
}

.time-range-input {
  position: absolute;
  inset: -4px -8px;
  width: calc(100% + 16px);
  height: calc(100% + 8px);
  margin: 0;
  opacity: 0;
  cursor: pointer;
}

.time-nodes {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 2px;
}

.time-node-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: transparent;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1.2;
  color: var(--text-muted, #71717a);
  cursor: pointer;
  white-space: nowrap;
  text-align: center;
  transition: color 0.14s ease;
}

.time-node-btn:hover {
  color: var(--text-primary, #18181b);
}

.time-node-btn.is-active {
  color: var(--accent, #2563eb);
  font-weight: 700;
}

.time-slider-control:is(.is-monitoring, .is-sites) .time-node-btn:first-child.is-active {
  justify-content: flex-start;
}

.time-slider-control:is(.is-monitoring, .is-sites) .time-node-btn:last-child.is-active {
  justify-content: flex-end;
}

.day-capsule {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 28px;
  padding: 2px;
  border-radius: 8px;
  background: rgba(24, 24, 27, 0.06);
  flex-shrink: 0;
}

.day-capsule-half {
  min-width: 48px;
  height: 24px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}

.day-capsule-half.is-raised {
  background: rgba(255, 255, 255, 0.88);
  color: var(--text-primary, #18181b);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(24, 24, 27, 0.08);
}

.day-capsule-half.is-sunken {
  background: transparent;
  color: var(--text-muted, #71717a);
}

.day-capsule-half.is-sunken:hover {
  color: var(--text-primary, #18181b);
}

/* 路况状态改为无按钮边框的轻量状态文字，避免与可点击按钮混淆 */
.road-scenario-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  border: none;
  background: transparent;
  font-size: 11.5px;
  font-weight: 600;
  color: #52525b;
  white-space: nowrap;
  flex-shrink: 0;
}

.road-scenario-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.road-scenario-pill.is-smooth {
  background: #ecfdf5;
  border-color: #a7f3d0;
  color: #047857;
}
.road-scenario-pill.is-smooth .road-scenario-dot { background: #10b981; }

.road-scenario-pill.is-slow {
  background: #fffbeb;
  border-color: #fde68a;
  color: #b45309;
}
.road-scenario-pill.is-slow .road-scenario-dot { background: #f59e0b; }

.road-scenario-pill.is-congested {
  background: #fef2f2;
  border-color: #fecaca;
  color: #b91c1c;
}
.road-scenario-pill.is-congested .road-scenario-dot { background: #ef4444; }

/* ==================== 右区：单色图标 + 配色切换 + 白底细框主按钮 ==================== */
.nav-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.felt-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary, #18181b);
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.felt-icon-btn:hover {
  background: rgba(24, 24, 27, 0.06);
}

.felt-icon-btn.is-active {
  background: var(--accent-soft, #e8effc);
  color: var(--accent, #2563eb);
}

.felt-icon-btn.is-theme-toggle.is-dark-active {
  background: rgba(217, 27, 107, 0.16);
  color: #f472b6;
}

.felt-text-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary, #18181b);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease;
}

.felt-text-btn:hover:not(:disabled) {
  background: rgba(24, 24, 27, 0.06);
}

.felt-done-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px;
  padding: 0 11px;
  border: 1px solid var(--border-strong, rgba(24, 24, 27, 0.14));
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.78);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary, #18181b);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.felt-done-btn:hover:not(:disabled) {
  background: #ffffff;
  border-color: rgba(24, 24, 27, 0.24);
}

.felt-done-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

/* 纯状态读数：去按钮边框外壳，避免与可点击按钮混淆 */
.felt-outline-pill {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted, #71717a);
  white-space: nowrap;
}

/* ==================== 仿 Google 登录头像按钮与账号弹窗卡片 ==================== */
.google-user-wrap {
  position: relative;
  flex-shrink: 0;
}

.google-avatar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 2px;
  border: none;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
  transition: background-color 0.15s ease, box-shadow 0.15s ease;
}

.google-avatar-btn:hover {
  background: rgba(24, 24, 27, 0.08);
}

.google-avatar-btn.is-open {
  background: rgba(37, 99, 235, 0.14);
  box-shadow: 0 0 0 2px var(--accent-border, rgba(37, 99, 235, 0.3));
}

.google-avatar-circle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: linear-gradient(135deg, #2563eb 0%, #4f46e5 100%);
  color: #ffffff;
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.01em;
  user-select: none;
  box-shadow: 0 1px 3px rgba(37, 99, 235, 0.28);
}

.google-account-card {
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  z-index: 65;
  width: 268px;
  padding: 12px 14px 14px;
  border-radius: 20px;
  border: 1px solid var(--border-hairline, rgba(24, 24, 27, 0.1));
  background: var(--surface-card, #eef0f4);
  box-shadow:
    0 14px 36px rgba(15, 23, 42, 0.16),
    0 2px 8px rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.gac-top-bar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 24px;
}

.gac-identity {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary, #52525b);
  max-width: 196px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gac-close-btn {
  position: absolute;
  right: -2px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-muted, #71717a);
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.gac-close-btn:hover {
  background: rgba(24, 24, 27, 0.07);
  color: var(--text-primary, #18181b);
}

.gac-close-btn svg {
  width: 14px;
  height: 14px;
}

.gac-profile {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 2px 0 4px;
}

.gac-avatar-lg {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  margin-bottom: 4px;
  border-radius: 50%;
  background: linear-gradient(135deg, #2563eb 0%, #4f46e5 100%);
  color: #ffffff;
  font-size: 23px;
  font-weight: 700;
  user-select: none;
  box-shadow: 0 6px 16px rgba(37, 99, 235, 0.26);
}

.gac-online-dot {
  position: absolute;
  right: 1px;
  bottom: 1px;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: #10b981;
  border: 2.5px solid var(--surface-card, #eef0f4);
}

.gac-greeting {
  font-size: 16px;
  font-weight: 600;
  line-height: 1.25;
  color: var(--text-primary, #18181b);
}

.gac-session-meta {
  font-size: 11px;
  color: var(--text-muted, #71717a);
  font-variant-numeric: tabular-nums;
}

.gac-action-sheet {
  padding: 4px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.82);
  border: 1px solid var(--border-hairline, rgba(24, 24, 27, 0.07));
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.gac-action-divider {
  height: 1px;
  margin: 2px 8px;
  background: var(--border-hairline, rgba(24, 24, 27, 0.07));
}

.gac-more-btn,
.gac-signout-btn {
  width: 100%;
  height: 38px;
  padding: 0 14px;
  border: none;
  border-radius: 10px;
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary, #18181b);
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.gac-more-btn:hover {
  background: rgba(37, 99, 235, 0.09);
  color: #2563eb;
}

.gac-signout-btn:hover:not(:disabled) {
  background: rgba(220, 38, 38, 0.08);
  color: #dc2626;
}

.gac-signout-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

.gac-signout-ico {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.btn-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.refresh-icon.is-spinning {
  animation: nav-spin 0.45s linear infinite;
}

@keyframes nav-spin {
  to {
    transform: rotate(360deg);
  }
}

.felt-report-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--border-strong, rgba(24, 24, 27, 0.14));
  background: rgba(255, 255, 255, 0.78);
  color: var(--text-primary, #18181b);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.felt-report-btn:hover {
  background: #ffffff;
  border-color: rgba(24, 24, 27, 0.24);
}

.felt-report-btn.is-active {
  background: var(--accent-soft, #e8effc);
  border-color: rgba(37, 99, 235, 0.34);
  color: var(--accent, #2563eb);
}

.felt-report-btn.has-unread {
  border-color: rgba(239, 68, 68, 0.35);
  background: rgba(254, 242, 242, 0.9);
  color: #b91c1c;
}

.felt-report-btn.has-unread:hover {
  background: #fee2e2;
  border-color: rgba(239, 68, 68, 0.5);
}

.felt-report-badge {
  min-width: 16px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: #ef4444;
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

:global(:root[data-theme="dark"]) .felt-report-btn {
  background: #202024;
  border-color: rgba(255, 255, 255, 0.16);
  color: #f4f4f5;
}

:global(:root[data-theme="dark"]) .felt-report-btn:hover {
  background: #2a2a30;
  border-color: rgba(255, 255, 255, 0.28);
}

:global(:root[data-theme="dark"]) .felt-report-btn.is-active {
  background: rgba(59, 130, 246, 0.22);
  border-color: rgba(96, 165, 250, 0.45);
  color: #93c5fd;
}

:global(:root[data-theme="dark"]) .felt-report-btn.has-unread {
  background: rgba(239, 68, 68, 0.18);
  border-color: rgba(248, 113, 113, 0.42);
  color: #fca5a5;
}

:global(:root[data-theme="dark"]) .road-scenario-pill {
  background: rgba(39, 39, 42, 0.88);
  border-color: rgba(255, 255, 255, 0.12);
  color: #e4e4e7;
}

:global(:root[data-theme="dark"]) .gac-more-btn:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #10e8a0;
}
.reset-morning-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-primary, #18181b);
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.region-switcher {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.region-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  max-width: 132px;
  padding: 0 8px 0 7px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: rgba(248, 250, 252, 0.85);
  color: #334155;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.region-pill-btn:hover,
.region-pill-btn.is-open {
  background: #ffffff;
  border-color: rgba(37, 99, 235, 0.4);
  color: #0f172a;
}

.region-pill-btn.is-demo {
  border-color: rgba(217, 119, 6, 0.35);
  background: rgba(254, 243, 199, 0.55);
  color: #92400e;
}

.region-pin-ico {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  color: #2563eb;
}

.region-pill-btn.is-demo .region-pin-ico {
  color: #d97706;
}

.region-pill-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.region-caret-ico {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  opacity: 0.7;
}

.region-dropdown {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  width: 248px;
  padding: 6px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: #ffffff;
  box-shadow: 0 14px 36px rgba(15, 23, 42, 0.16);
  z-index: 120;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.region-dropdown-head {
  padding: 4px 8px 6px;
  font-size: 11px;
  font-weight: 600;
  color: #64748b;
}

.region-option {
  width: 100%;
  padding: 7px 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  text-align: left;
  color: #0f172a;
}

.region-option:hover {
  background: #f1f5f9;
}

.region-option.is-active {
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
}

.region-option-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.region-option-name {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.25;
}

.region-option-city {
  font-size: 11px;
  color: #64748b;
}

.region-option-tag {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  flex-shrink: 0;
}

.region-option-tag.is-base {
  background: rgba(16, 185, 129, 0.12);
  color: #047857;
}

.region-option-tag.is-sim {
  background: rgba(245, 158, 11, 0.14);
  color: #b45309;
}

.region-dropdown-divider {
  height: 1px;
  margin: 4px 2px;
  background: rgba(15, 23, 42, 0.08);
}

.region-compare-entry {
  width: 100%;
  padding: 7px 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  color: #2563eb;
  cursor: pointer;
}

.region-compare-entry:hover {
  background: rgba(37, 99, 235, 0.08);
}

.region-compare-sub {
  font-size: 11px;
  font-weight: 400;
  color: #64748b;
}

:global(:root[data-theme="dark"]) .region-pill-btn {
  background: rgba(39, 39, 42, 0.88);
  border-color: rgba(255, 255, 255, 0.14);
  color: #e4e4e7;
}

:global(:root[data-theme="dark"]) .region-pill-btn.is-demo {
  background: rgba(217, 119, 6, 0.22);
  border-color: rgba(251, 191, 36, 0.4);
  color: #fde68a;
}

:global(:root[data-theme="dark"]) .region-dropdown {
  background: #1c1c21;
  border-color: rgba(255, 255, 255, 0.12);
}

:global(:root[data-theme="dark"]) .region-option {
  color: #f4f4f5;
}

:global(:root[data-theme="dark"]) .region-option:hover {
  background: rgba(255, 255, 255, 0.07);
}

:global(:root[data-theme="dark"]) .region-option.is-active {
  background: rgba(59, 130, 246, 0.18);
  color: #93c5fd;
}

:global(:root[data-theme="dark"]) .region-dropdown-divider {
  background: rgba(255, 255, 255, 0.1);
}

:global(:root[data-theme="dark"]) .region-compare-entry {
  color: #60a5fa;
}

.live-controls-group {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.live-pill-btn {
  height: 28px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: rgba(255, 255, 255, 0.88);
  color: #334155;
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.live-pill-btn:hover {
  background: #ffffff;
  border-color: rgba(15, 23, 42, 0.24);
  color: #0f172a;
}

.live-pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #94a3b8;
  flex-shrink: 0;
}

.live-pill-btn.is-active {
  background: rgba(16, 185, 129, 0.14);
  border-color: rgba(16, 185, 129, 0.45);
  color: #047857;
}

.live-pill-btn.is-active .live-pill-dot {
  background: #10b981;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.25);
}

.live-pill-btn.is-traffic.is-active {
  background: rgba(245, 158, 11, 0.15);
  border-color: rgba(245, 158, 11, 0.5);
  color: #b45309;
}

:global(:root[data-theme="dark"]) .live-pill-btn {
  background: rgba(39, 39, 42, 0.86);
  border-color: rgba(255, 255, 255, 0.14);
  color: #cbd5e1;
}

:global(:root[data-theme="dark"]) .live-pill-btn.is-active {
  background: rgba(16, 185, 129, 0.22);
  border-color: rgba(52, 211, 153, 0.5);
  color: #6ee7b7;
}

:global(:root[data-theme="dark"]) .live-pill-btn.is-traffic.is-active {
  background: rgba(245, 158, 11, 0.24);
  border-color: rgba(251, 191, 36, 0.55);
  color: #fde68a;
}
</style>
