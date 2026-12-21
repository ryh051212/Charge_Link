<script setup>
import { computed, defineAsyncComponent, inject, onBeforeUnmount, onMounted, ref, toRef, watch } from 'vue'
import RubberSegment from '../components/RubberSegment.vue'
import { shouldConnectCollabSse } from './collabSsePolicy.js'
import { formatAnalysisPeriodLabel } from '../../features/service/models/serviceNav.js'
import { MEASURE_TOOL_OPTIONS } from '../../features/map/models/mapMeasure.js'
import { useTopNavCollabStream } from './useTopNavCollabStream.js'

const UserProfileCarrowModal = defineAsyncComponent(() => import('../../features/auth/components/UserProfileCarrowModal.vue'))

const props = defineProps({
  activeTab: { type: String, required: true },
  routeHash: { type: String, required: true },
  dayType: { type: String, required: true },
  timePeriod: { type: String, required: true },
  settingsOpen: { type: Boolean, default: false },
  navTabs: { type: Array, required: true },
  dayTypeOptions: { type: Array, required: true },
  timePeriodOptions: { type: Array, required: true },
  roadScenario: { type: Object, default: null },
  dataScopeLabel: { type: String, default: '情景估算' },
  dataScopeNote: { type: String, default: '' },
  refreshing: { type: Boolean, default: false },
  siteIsDistrictAll: { type: Boolean, default: false },
  sitePlanReady: { type: Boolean, default: false },
  is3dMode: { type: Boolean, default: false },
  darkTheme: { type: Boolean, default: false },
  aiOpen: { type: Boolean, default: false },
  activeMeasureTool: { type: String, default: '' },
  measureCount: { type: Number, default: 0 },
  authUser: { type: Object, default: null },
  loggingOut: { type: Boolean, default: false },
  profileWorkspace: { type: Object, default: null },
  regions: { type: Array, default: () => [] },
  activeRegionId: { type: String, default: 'weidu' },
})

const emit = defineEmits([
  'select-tab', 'change-day-type', 'change-time-period', 'toggle-settings', 'export-analysis',
  'reset-filters', 'refresh-service', 'toggle-site-index', 'open-site-plans', 'export-site-plan',
  'toggle-3d', 'reset-view', 'toggle-theme', 'toggle-ai-panel', 'select-measure-tool', 'clear-measurements',
  'collab-live-event', 'sse-status-change', 'session-expired', 'logout',
  'select-region', 'open-region-compare', 'open-region-import',
])

const isMonitoringTab = computed(() => props.activeTab === 'monitoring')
const isSitesTab = computed(() => props.activeTab === 'sites')
const isInboxTab = computed(() => props.activeTab === 'inbox')

const regionMenuOpen = ref(false)
const regionMenuRef = ref(null)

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

function handleOpenRegionImport() {
  regionMenuOpen.value = false
  emit('open-region-import')
}

const userMenuOpen = ref(false)
const userMenuRef = ref(null)
const roster = inject('collabStaff')
const profileModalOpen = ref(false)
const profileActiveNav = ref('analysis')
const reportsActive = computed(() => shouldConnectCollabSse(
  props.authUser, props.activeTab, profileModalOpen.value && profileActiveNav.value === 'staff',
))
const unreadPollingActive = computed(() => Boolean(props.authUser) && isInboxTab.value)
defineExpose({ handleOpenProfileMore })

useTopNavCollabStream({
  reportsActive, unreadPollingActive, authUser: toRef(props, 'authUser'), isInboxTab, roster,
  onSseStatusChange: connected => emit('sse-status-change', connected),
  onLiveEvent: event => emit('collab-live-event', event),
  onSessionExpired: () => emit('session-expired'),
  onAuthCleared: closeProfile,
})

watch(() => props.activeTab, () => {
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
  const matched = props.timePeriodOptions[Number(event.target.value)]
  if (matched) selectTimePeriod(matched.value)
}

function selectTimePeriod(value) {
  if (value !== props.timePeriod) {
    emit('change-time-period', value)
  }
}

function getTimeNodeLabel(option) {
  if (!isSitesTab.value && !isMonitoringTab.value) return option.label
  return formatAnalysisPeriodLabel(option.value, option.label, props.timePeriod === option.value)
}

function toggleUserMenu() {
  userMenuOpen.value = !userMenuOpen.value
}

function openOpsWorkspace() {
  userMenuOpen.value = false
  emit('select-tab', 'inbox')
}

function closeProfile() {
  profileModalOpen.value = false
  profileActiveNav.value = 'analysis'
}

function handleOpenProfileMore(initialNav = 'analysis') {
  if (!props.authUser) return
  userMenuOpen.value = false
  profileActiveNav.value = initialNav
  profileModalOpen.value = true
}

function handleLogoutClick() {
  if (props.loggingOut) return
  userMenuOpen.value = false
  emit('logout')
}

const resettingSpin = ref(false)
let resetSpinTimer = null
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

function handleDocClick(event) {
  if (regionMenuOpen.value && regionMenuRef.value && !regionMenuRef.value.contains(event.target)) {
    regionMenuOpen.value = false
  }
  if (userMenuOpen.value && userMenuRef.value && !userMenuRef.value.contains(event.target)) {
    userMenuOpen.value = false
  }
}

function handleDocKeydown(event) {
  if (profileModalOpen.value || isInboxTab.value) return
  if (event.key === 'Escape') {
    if (regionMenuOpen.value || userMenuOpen.value) {
      regionMenuOpen.value = false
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
    userMenuOpen.value = false
    const nextTool = props.activeMeasureTool === matchedTool.id ? '' : matchedTool.id
    emit('select-measure-tool', nextTool)
  }
}

onMounted(() => {
  document.addEventListener('click', handleDocClick)
  document.addEventListener('keydown', handleDocKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', handleDocClick)
  document.removeEventListener('keydown', handleDocKeydown)
  if (resetSpinTimer !== null) {
    window.clearTimeout(resetSpinTimer)
    resetSpinTimer = null
  }
})
</script>

<template>
  <div class="top-navbar">
    <!-- 左区：品牌与规划三视图 -->
    <div class="nav-left">
      <a class="brand-block"
        :href="props.routeHash" aria-label="ChargeLink 首页" @click.prevent="emit('select-tab', 'sites')"
      >
        <span class="brand-wordmark">
          <span class="brand-charge">Charge</span><svg
            class="brand-bolt" viewBox="0 0 14 18" fill="none"
            aria-hidden="true"
          >
            <path d="M8.6 1.2 2.4 9.8h4.2L5.4 16.8l6.2-8.6H7.4L8.6 1.2Z"
              fill="currentColor"
            />
          </svg><span class="brand-link">Link</span>
        </span>
      </a>

      <nav class="planning-tabs" aria-label="规划视图">
        <a v-for="tab in props.navTabs"
          :key="tab.key" :href="tab.hash" :aria-current="props.activeTab === tab.key ? 'page' : undefined"
          @click.prevent="emit('select-tab', tab.key)"
        >{{ tab.label }}</a>
      </nav>

      <!-- 研究区切换胶囊与跨区迁移对比入口 -->
      <div ref="regionMenuRef" class="region-switcher">
        <button type="button"
          class="region-pill-btn"
          :class="{ 'is-open': regionMenuOpen, 'is-demo': activeRegionItem.is_simulated }"
          :aria-expanded="regionMenuOpen" aria-label="切换研究区或查看跨区对比"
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
          <button v-for="reg in (props.regions.length ? props.regions : [activeRegionItem])"
            :key="reg.id" type="button" role="menuitemradio"
            class="region-option" :class="{ 'is-active': reg.id === props.activeRegionId }"
            :aria-checked="reg.id === props.activeRegionId" @click="handleSelectRegion(reg.id)"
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
          <button type="button"
            role="menuitem" class="region-compare-entry" @click="handleOpenRegionCompare"
          >
            <span>跨区迁移对比…</span>
            <span class="region-compare-sub">覆盖率与选址增益</span>
          </button>
          <button type="button"
            role="menuitem" class="region-compare-entry" @click="handleOpenRegionImport"
          >
            <span>+ 导入新地区资料…</span>
            <span class="region-compare-sub">渠道搜集 / 上传 / 模拟</span>
          </button>
        </div>
      </div>
    </div>

    <div class="nav-center" aria-label="研究时段与空间测量工具">
      <!-- 日型切换与四节点时段滑轨 -->
      <RubberSegment class="day-capsule"
        role="radiogroup" aria-label="日型选择" equal-slots :items="props.dayTypeOptions"
        :model-value="props.dayType" @update:model-value="selectDayType"
      />
      <div class="time-slider-control"
        :class="{ 'is-monitoring': isMonitoringTab, 'is-sites': isSitesTab }" role="group"
        aria-label="一天时段拖拉滑动条"
      >
        <div class="time-track-box">
          <div class="time-track-rail" aria-hidden="true">
            <div class="time-track-fill"
              :style="{ width: `${sliderProgressPercent}%` }"
            ></div>
            <span v-for="(option, index) in props.timePeriodOptions"
              :key="option.value" class="time-track-tick"
              :class="{
                'is-active': index === activeTimeIndex,
                'is-passed': index < activeTimeIndex,
              }"
              :style="{
                left: `${props.timePeriodOptions.length > 1 ? (index / (props.timePeriodOptions.length - 1)) * 100 : 0}%`,
              }"
            ></span>
          </div>

          <input type="range"
            class="time-range-input" aria-label="时段拖拉选择" :min="0"
            :max="Math.max(0, props.timePeriodOptions.length - 1)" :step="1" :value="activeTimeIndex"
            @input="handleTimeSliderInput"
          />
        </div>

        <div class="time-nodes">
          <button v-for="option in props.timePeriodOptions"
            :key="option.value" type="button" class="time-node-btn"
            :class="{ 'is-active': props.timePeriod === option.value }"
            :aria-pressed="props.timePeriod === option.value" @click="selectTimePeriod(option.value)"
          >
            <span>{{ getTimeNodeLabel(option) }}</span>
          </button>
        </div>
      </div>

      <span v-if="isMonitoringTab && props.roadScenario"
        class="road-scenario-pill" :class="`is-${props.roadScenario.tone}`"
        :title="props.roadScenario.note"
      >
        <span class="road-scenario-dot" aria-hidden="true"></span>
        <span>{{ props.roadScenario.label }}</span>
      </span>
    </div>

    <!-- 右区：地图工具、主题、模块操作与账号 -->
    <div class="nav-right">
      <!-- 2D / 3D 顶栏同步快捷按钮 -->
      <div class="felt-tip-host is-right">
        <button type="button"
          class="felt-icon-btn" :class="{ 'is-active': props.is3dMode }" :aria-pressed="props.is3dMode"
          aria-label="切换 2D 或 3D 城市视图" @click="emit('toggle-3d')"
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

      <!-- 复位当前研究区全景 -->
      <div class="felt-tip-host is-right">
        <button type="button"
          class="felt-icon-btn" :aria-label="`复位${activeRegionLabel}全景视角`" @click="emit('reset-view')"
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
        <button type="button"
          class="felt-icon-btn" :class="{ 'is-active': props.aiOpen }" :aria-pressed="props.aiOpen"
          aria-label="打开或关闭 AI 地图助手" @click="emit('toggle-ai-panel')"
        >
          <svg class="felt-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path d="M9 2.4 10.6 6.4 14.6 8 10.6 9.6 9 13.6 7.4 9.6 3.4 8 7.4 6.4 9 2.4Z"
              stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"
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
        <button type="button"
          class="felt-icon-btn is-theme-toggle" :class="{ 'is-dark-active': props.darkTheme }"
          :aria-pressed="props.darkTheme" :aria-label="props.darkTheme ? '切换为浅色主题' : '切换为 Atlas 黑色系主题'"
          @click="emit('toggle-theme')"
        >
          <svg v-if="props.darkTheme" class="felt-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <circle cx="9" cy="9" r="3.4" stroke="currentColor" stroke-width="1.45" />
            <path
              d="M9 2.2v1.6M9 14.2v1.6M2.2 9h1.6M14.2 9h1.6M4.2 4.2l1.1 1.1M12.7 12.7l1.1 1.1M13.8 4.2l-1.1 1.1M5.3 12.7l-1.1 1.1"
              stroke="currentColor" stroke-width="1.4" stroke-linecap="round"
            />
          </svg>
          <svg v-else class="felt-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path d="M14.4 10.6A5.8 5.8 0 0 1 7.4 3.6a5.8 5.8 0 1 0 7 7Z"
              stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"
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
          <button type="button"
            class="felt-icon-btn" aria-label="刷新服务监控数据" :disabled="props.refreshing"
            @click="emit('refresh-service')"
          >
            <svg class="felt-ico refresh-icon"
              :class="{ 'is-spinning': props.refreshing }" viewBox="0 0 18 18" fill="none"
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
          <button type="button"
            class="felt-icon-btn" aria-label="同步最新站点与移动端回传数据" :disabled="props.refreshing"
            @click="emit('refresh-service')"
          >
            <svg class="felt-ico refresh-icon"
              :class="{ 'is-spinning': props.refreshing }" viewBox="0 0 18 18" fill="none"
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
          <button type="button"
            class="felt-icon-btn" aria-label="重置全部筛选与测量" @click="handleResetClick"
          >
            <svg class="felt-ico refresh-icon"
              :class="{ 'is-spinning': resettingSpin }" viewBox="0 0 18 18" fill="none"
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

      <template v-if="props.authUser">
        <span class="felt-divider" aria-hidden="true"></span>
        <div ref="userMenuRef"
          class="google-user-wrap felt-tip-host is-right" :class="{ 'is-popover-open': userMenuOpen }"
        >
          <button type="button"
            class="google-avatar-btn" :class="{ 'is-open': userMenuOpen }" :aria-expanded="userMenuOpen"
            aria-haspopup="dialog" :aria-label="`账号菜单：${props.authUser.username}`" @click="toggleUserMenu"
          >
            <span class="google-avatar-circle">{{ userInitial }}</span>
          </button>
          <div class="felt-hover-tip" role="tooltip">
            <strong>ChargeLink 账号</strong>
            <span>{{ props.authUser.username }} · 点击查看账号与退出登录</span>
          </div>

          <div v-if="userMenuOpen"
            class="google-account-card" role="dialog" aria-label="当前登录账号信息"
          >
            <div class="gac-top-bar">
              <span class="gac-identity">{{ props.authUser.username }} · ChargeLink</span>
              <button type="button"
                class="gac-close-btn" aria-label="关闭账号面板" @click="userMenuOpen = false"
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
                type="button" class="gac-more-btn" :aria-current="isInboxTab ? 'page' : undefined"
                title="进入独立的站点回传与运维工作台" @click="openOpsWorkspace"
              >运维协同台</button>
              <div class="gac-action-divider" aria-hidden="true"></div>
              <button type="button"
                class="gac-more-btn" @click="handleOpenProfileMore('analysis')"
              >
                <svg class="gac-signout-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                  <rect x="2.6" y="3.2" width="12.8" height="11.6" rx="2.4" stroke="currentColor" stroke-width="1.45" />
                  <path d="M6.6 3.2v11.6M9.4 7h3.4M9.4 10.6h3.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
                </svg>
                <span>查看更多</span>
              </button>
              <div class="gac-action-divider" aria-hidden="true"></div>

              <button type="button"
                class="gac-signout-btn" :disabled="props.loggingOut" @click="handleLogoutClick"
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

    <UserProfileCarrowModal v-if="profileModalOpen"
      :open="profileModalOpen" :auth-user="props.authUser" :session-expiry-label="sessionExpiryLabel"
      :workspace="props.profileWorkspace" :initial-nav="profileActiveNav" :regions="props.regions"
      :active-region-id="props.activeRegionId" @active-nav-change="nav => { profileActiveNav = nav }"
      @open-plans-library="() => { closeProfile(); emit('open-site-plans') }" @close="closeProfile"
    />
  </div>
</template>

<style scoped src="./TopNavBar.css"></style>
