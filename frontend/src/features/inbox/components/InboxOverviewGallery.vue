<script setup>
import { computed, ref } from 'vue'
import {
  buildStationMicroBar,
  FALLBACK_PHOTO_SVG,
  INBOX_ROLES,
  isAbnormalStation,
} from '../models/stationInboxModel.js'
import { computeStationExceptionPriority } from '../models/inboxWorkflowModel.js'
import { classifyStationVisualScene } from '../models/stationCoverMatcher.js'
import { resolveStationCoverWithAssets } from '../models/stationCoverAssets.js'
import RubberSegment from '../../../shared/components/RubberSegment.vue'
import DsIcon from './DsIcon.vue'
import InboxRoleIcon from './InboxRoleIcon.vue'
import InboxSpatialStage from './InboxSpatialStage.vue'

// 站点实况总览页（v13）：
// - 标题栏（大标题 + 雾化范围选择胶囊 + 黑色雾化玻璃视图切换），卡片墙下附独立对称工具栏（实景影像/卫星航拍 + 排序）；
// - 充实型极简站点卡（按真实物理属性匹配 5 类写实建筑实景或真坐标 Z17 卫星航拍双模封面、异常角标、微缩枪位条与联动状态）；
// - 2D 真实高德地图总览（支持 v13 沉浸式全屏与可隐藏左下浮卡） & 3D 真实魏都城市站网沙盘。

const props = defineProps({
  activeChannel: {
    type: String,
    default: 'all',
  },
  activeRole: {
    type: String,
    default: 'all',
  },
  searchQuery: {
    type: String,
    default: '',
  },
  scopeOptions: {
    type: Array,
    default: () => [],
  },
  gridMode: {
    type: String,
    default: 'split', // 'split'（列表+2D默认） | 'list' | 'cards' | 'map' | '3d'
  },
  sortBy: {
    type: String,
    default: 'fault',
  },
  pagedSnapshots: {
    type: Array,
    default: () => [],
  },
  totalVisibleCount: {
    type: Number,
    default: 0,
  },
  allSnapshots: {
    type: Array,
    default: () => [],
  },
  focusSnapshot: {
    type: Object,
    default: null,
  },
  stations: {
    type: Array,
    default: () => [],
  },
  boundaryGeojson: {
    type: Object,
    default: null,
  },
  fieldSurveys: {
    type: Array,
    default: () => [],
  },
  plots: {
    type: Array,
    default: () => [],
  },
  activeDispatch: {
    type: Object,
    default: null,
  },
  openFaultReports: {
    type: Array,
    default: () => [],
  },
  bayOverridesFor3D: {
    type: Object,
    default: () => ({}),
  },
  mapLayers: {
    type: Object,
    default: () => ({ errors: true, plots: true, arcs: true, heat: true }),
  },
  mapFullscreen: {
    type: Boolean,
    default: false,
  },
  mapCalloutHidden: {
    type: Boolean,
    default: false,
  },
  pendingFlyTo: {
    type: Object,
    default: null,
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  darkTheme: {
    type: Boolean,
    default: false,
  },
  operationalImpact: {
    type: Object,
    default: null,
  },
  abnormalCount: {
    type: Number,
    default: 0,
  },
  selectedStationId: {
    type: String,
    default: '',
  },
})

const emit = defineEmits([
  'update:activeChannel',
  'clear-role',
  'clear-search',
  'update:gridMode',
  'update:sortBy',
  'select-overview-station',
  'open-station',
  'load-more',
  'reset-filters',
  'fix-bay',
  'fix-cover',
  'open-survey',
  'toggle-layer',
  'toggle-fullscreen',
  'toggle-full-seal',
  'open-state-control',
  'run-sim',
  'update:mapCalloutHidden',
  'notify',
])

// 区分「无站点数据」与「关键词/角色/频道筛选为空」，避免误导成同一原因
const emptyStateMeta = computed(() => {
  const totalStations = props.allSnapshots.length
  const query = props.searchQuery.trim()
  const roleKey = props.activeRole
  const roleName = INBOX_ROLES[roleKey]?.name || roleKey
  const channelLabel = props.scopeOptions.find(opt => opt.value === props.activeChannel)?.label || props.activeChannel

  if (totalStations === 0) {
    return {
      title: '暂无站点实况数据',
      primaryLabel: '',
      primaryAction: '',
      secondaryLabel: '',
    }
  }
  if (query) {
    return {
      title: `未找到包含「${query}」的站点`,
      primaryLabel: '清空搜索',
      primaryAction: 'clear-search',
      secondaryLabel: (roleKey !== 'all' || props.activeChannel !== 'all') ? '重置全部筛选' : '',
    }
  }
  if (roleKey !== 'all') {
    return {
      title: `「${roleName}」筛选下无匹配站点`,
      primaryLabel: `清除「${roleName}」筛选`,
      primaryAction: 'clear-role',
      secondaryLabel: props.activeChannel !== 'all' ? '查看全部站点' : '',
      showAll: true,
    }
  }
  if (props.activeChannel === 'abnormal') {
    return {
      title: '当前暂无异常问题站点',
      primaryLabel: `查看全部站点 (${totalStations})`,
      primaryAction: 'show-all',
      secondaryLabel: '一键演练模拟异常',
      secondaryAction: 'run-sim',
    }
  }
  return {
    title: `「${channelLabel}」下暂无匹配站点`,
    primaryLabel: '清除筛选',
    primaryAction: 'reset',
    secondaryLabel: '',
  }
})

function handleEmptySecondary() {
  if (emptyStateMeta.value.secondaryAction === 'run-sim') {
    emit('run-sim', 'pack')
    return
  }
  const showAll = emptyStateMeta.value.showAll
  emit('reset-filters')
  if (showAll) emit('update:activeChannel', 'all')
}

function handleEmptyPrimary() {
  const act = emptyStateMeta.value.primaryAction
  if (act === 'clear-search') {
    emit('clear-search')
  } else if (act === 'clear-role') {
    emit('clear-role')
  } else if (act === 'show-all') {
    emit('update:activeChannel', 'all')
  } else if (act === 'reset') {
    emit('reset-filters')
  }
}

const spatialRef = ref(null)
const overview3dScope = ref('station') // 进入 3D 默认直飞最高优先级异常站点，并支持一键切回魏都全区
const coverDisplayMode = ref('scene') // 'scene'（真实属性匹配实景影像） | 'satellite'（真实经纬度卫星遥感航拍）

const CHANNELS = [
  { value: 'abnormal', label: '问题站' },
  { value: 'all', label: '全部站' },
]

const SORT_MODES = [
  { id: 'fault', label: '异常优先' },
  { id: 'report', label: '回传量' },
  { id: 'name', label: '名称' },
]

const totalAllStations = computed(() => (Array.isArray(props.allSnapshots) ? props.allSnapshots.length : 0))
const isProblemChannel = computed(() => props.activeChannel !== 'all')
const isSplitView = computed(() => props.gridMode === 'split')
const isSpatialView = computed(() => props.gridMode === 'map' || props.gridMode === '3d')
const isListOrCards = computed(() => props.gridMode === 'cards' || props.gridMode === 'list')
const has2DMapVisible = computed(() => props.gridMode === 'split' || props.gridMode === 'map')

function selectGridMode(mode) {
  emit('update:gridMode', mode)
}

function toggleCoverDisplayMode() {
  coverDisplayMode.value = coverDisplayMode.value === 'scene' ? 'satellite' : 'scene'
}

const activeSpatialFocus = computed(() => {
  if (props.focusSnapshot) return props.focusSnapshot
  const topErr = (props.allSnapshots || []).find(isAbnormalStation)
  return topErr || props.pagedSnapshots[0] || props.allSnapshots[0] || null
})

function stationImpactOf(sid) {
  return props.operationalImpact?.stationImpactsById?.[sid] || null
}

// 列表视图将站名严格限制在 6 字以内，超出补省略号并保留完整名供 hover 浮层显示
function formatListStationName(name) {
  const full = String(name || '').trim()
  const chars = Array.from(full)
  if (chars.length <= 6) return { short: full || '未命名', full: full || '未命名', truncated: false }
  return { short: `${chars.slice(0, 6).join('')}…`, full, truncated: true }
}

// 列表头像取站名首字，并按真实物理站型/超充类型分色，确保不同类型一目了然
function resolveStationAvatarMeta(snap) {
  const full = String(snap?.station?.name || '').trim()
  const initial = Array.from(full)[0] || '站'
  const scene = classifyStationVisualScene(snap?.station)
  const kind = String(snap?.station?.kindLabel || '')
  if (kind === '超充') {
    return { initial, tone: 'super', sceneLabel: scene.label }
  }
  if (scene.key === 'underground') {
    return { initial, tone: 'underground', sceneLabel: scene.label }
  }
  if (scene.key === 'large_hub') {
    return { initial, tone: 'hub', sceneLabel: scene.label }
  }
  if (scene.key === 'super_plaza') {
    return { initial, tone: 'plaza', sceneLabel: scene.label }
  }
  if (scene.key === 'community_topdown') {
    return { initial, tone: 'community', sceneLabel: scene.label }
  }
  return { initial, tone: 'roadside', sceneLabel: scene.label }
}

// 与底部回传表同步的新回传枪位提示：只取未闭环回传，聚合其枪号，避免与已闭环单混淆
function buildReportBayHint(snap) {
  const reps = Array.isArray(snap?.reps) ? snap.reps.filter(r => r && r.status !== 'closed') : []
  if (reps.length === 0) return null
  const bayNos = [...new Set(reps.map(r => String(r.bayNo || '')).filter(Boolean))]
  const unread = reps.filter(r => r.unread).length
  const bayText = bayNos.length
    ? `${bayNos.slice(0, 2).map(n => `${n} 枪`).join('、')}${bayNos.length > 2 ? '…' : ''}`
    : ''
  return {
    short: bayText ? `新回传 · ${bayText}` : `${unread ? '新回传' : '待处置回传'} ${reps.length} 条`,
    title: `${reps.length} 条未闭环回传${unread ? `（${unread} 条新到）` : ''}${bayText ? ` · 枪位 ${bayNos.join('、')}` : ''}`,
  }
}

const pagedCardsWithCover = computed(() => (
  (props.pagedSnapshots || []).map(snap => ({
    snap,
    priority: computeStationExceptionPriority(snap),
    avatar: resolveStationAvatarMeta(snap),
    nameInfo: formatListStationName(snap.station?.name),
    reportHint: buildReportBayHint(snap),
    cover: resolveStationCoverWithAssets(snap.station, {
      activeHour: props.activeHour,
      uploadedCover: snap.cover,
      coverMode: coverDisplayMode.value,
    }),
  }))
))

function handleCoverError(event, cover) {
  const img = event?.target
  if (!img) return
  const step = Number(img.dataset.fallbackStep || '0')
  if (step === 0 && cover?.fallbackSrc && img.src !== cover.fallbackSrc) {
    img.dataset.fallbackStep = '1'
    img.src = cover.fallbackSrc
    return
  }
  if (step <= 1 && cover?.localFallbackSrc && img.src !== cover.localFallbackSrc) {
    img.dataset.fallbackStep = '2'
    img.src = cover.localFallbackSrc
    return
  }
  img.onerror = null
  img.src = FALLBACK_PHOTO_SVG
}

function cardToneClass(snap) {
  if (snap.fault > 0 || snap.uploadIssues > 0) return 'has-alert'
  if (snap.unverifiedFaults > 0 || snap.blocked > 0 || snap.queue > 0) return 'has-warn'
  return ''
}

function coverBadges(snap) {
  const list = []
  if (snap.fullStationSealed) {
    list.push({ cls: 'danger', text: '全站封停' })
  } else if (snap.fault > 0) {
    list.push({ cls: 'danger', text: `${snap.fault} 枪故障` })
  } else if (snap.stationClosed) {
    list.push({ cls: 'muted', text: '暂停开放' })
  }
  if (snap.unverifiedFaults > 0) list.push({ cls: 'warn', text: `${snap.unverifiedFaults} 条故障待核实` })
  if (snap.conflictCount > 0) list.push({ cls: 'danger', text: `${snap.conflictCount} 枪冲突` })
  if (snap.blocked > 0) list.push({ cls: 'warn', text: `${snap.blocked} 枪占位` })
  return list.slice(0, 2)
}

function microBarCells(snap) {
  return buildStationMicroBar(snap.bays, 16)
}

function microBarTitle(snap) {
  const busy = Math.max(0, snap.bays.length - snap.idle)
  const errNos = snap.errorBays.map(b => b.no).slice(0, 4).join('、')
  return `空闲 ${snap.idle} 枪 · 非空闲 ${busy} 枪${errNos ? ` · 报错 ${errNos} 枪` : ''}`
}

function errBaysBrief(snap) {
  const nos = snap.errorBays.map(b => b.no)
  if (nos.length <= 3) return nos.join('·')
  return `${nos.slice(0, 2).join('·')}+${nos.length - 2}`
}

function locateErrorOnOverviewMap() {
  spatialRef.value?.focusFirstErrorStation?.()
}
</script>

<template>
  <div
    class="ib-overview-wrap ds-overview-card"
    :class="{ 'is-map-fs': props.mapFullscreen, 'is-dark-view': props.darkTheme }"
  >
    <!-- 统一 Design System 顶栏：标题 + 问题站/全部站 一键切换 + 卡片/列表/2D/3D + 全图模式 -->
    <header v-if="!props.mapFullscreen" class="ds-ov-hd">
      <div class="ds-ov-hd-left">
        <div class="ds-ov-title-wrap">
          <DsIcon name="station" :size="16" />
          <h2 class="ds-ov-title">{{ isProblemChannel ? '问题站点总览' : '全部站点总览' }}</h2>
        </div>

        <RubberSegment
          class="ds-ov-switch" role="tablist" aria-label="问题站与全部站切换"
          :items="CHANNELS" :model-value="isProblemChannel ? 'abnormal' : 'all'"
          @update:model-value="emit('update:activeChannel', $event)"
        >
          <template #item="{ item }">
            <span>{{ item.label }}</span>
            <em v-if="item.value === 'abnormal'" class="ds-ov-cnt ds-num" :class="{ 'is-hot': props.abnormalCount > 0 }">{{ props.abnormalCount }}</em>
            <em v-else class="ds-ov-cnt ds-num">{{ totalAllStations }}</em>
          </template>
        </RubberSegment>

        <button
          v-if="props.activeRole !== 'all'"
          type="button"
          class="ib-role-sync-chip"
          title="点击清除移动端回传角色筛选"
          @click="emit('clear-role')"
        >
          <InboxRoleIcon :role="props.activeRole" :size="12" />
          <span>{{ INBOX_ROLES[props.activeRole]?.name || props.activeRole }}</span>
          <span class="ib-rsc-x" aria-hidden="true">×</span>
        </button>
      </div>

      <div class="ds-ov-hd-right">
        <button
          v-if="has2DMapVisible"
          type="button"
          class="ds-ov-icon-btn"
          title="在地图上定位当前最高优先级异常站点"
          aria-label="定位异常站点"
          @click="locateErrorOnOverviewMap"
        >
          <DsIcon name="pin" :size="14" />
        </button>

        <button
          v-if="has2DMapVisible || props.gridMode === '3d'"
          type="button"
          class="ds-ov-icon-btn is-accent"
          title="放大至全图模式"
          aria-label="放大至全图模式"
          @click="emit('toggle-fullscreen')"
        >
          <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M8.8 2H12v3.2M5.2 12H2V8.8M12 2 8.2 5.8M2 12l3.8-3.8" />
          </svg>
        </button>

        <!-- 主视图切换：默认「列表 + 2D」，可切纯列表；卡片视图与 3D 沙盘降级为低干扰次级入口 -->
        <div class="ds-ov-pair" role="group" aria-label="主视图切换">
          <button
            type="button"
            class="ds-ov-pair-btn"
            :class="{ on: isSplitView || props.gridMode === 'map' }"
            title="异常优先列表 + 2D 态势地图（默认）"
            @click="selectGridMode('split')"
          >
            <DsIcon name="map" :size="13" />
            <span>列表+2D</span>
          </button>
          <button
            type="button"
            class="ds-ov-pair-btn"
            :class="{ on: props.gridMode === 'list' }"
            title="纯异常优先列表"
            @click="selectGridMode('list')"
          >
            <DsIcon name="list" :size="13" />
            <span>纯列表</span>
          </button>
        </div>

        <button
          type="button"
          class="ds-ov-quiet-btn"
          :class="{ on: props.gridMode === 'cards' }"
          title="次级视图：站点实景卡片墙"
          @click="selectGridMode(props.gridMode === 'cards' ? 'split' : 'cards')"
        >
          卡片
        </button>

        <button
          type="button"
          class="ds-ov-quiet-btn is-demo-3d"
          :class="{ on: props.gridMode === '3d' }"
          title="按需切换离线 3D 魏都城市沙盘演示"
          @click="selectGridMode(props.gridMode === '3d' ? 'split' : '3d')"
        >
          <DsIcon name="cube" :size="12" />
          <span>3D 沙盘</span>
        </button>
      </div>
    </header>

    <!-- 卡片墙与列表共用紧凑工具条：封面模式单钮切换 + 站数提示 + 排序下拉 -->
    <div v-if="!props.mapFullscreen && (isListOrCards || isSplitView)" class="ib-cards-toolbar">
      <div class="ib-cards-toolbar-left">
        <button
          v-if="props.gridMode === 'cards'"
          type="button"
          class="ds-ov-toggle-pill"
          :title="coverDisplayMode === 'scene' ? '点击切换为卫星航拍封面' : '点击切换为实景影像封面'"
          @click="toggleCoverDisplayMode"
        >
          <DsIcon :name="coverDisplayMode === 'scene' ? 'station' : 'map'" :size="12" />
          <span>{{ coverDisplayMode === 'scene' ? '实景影像' : '卫星航拍' }}</span>
        </button>
        <span class="ib-list-hint">
          共 {{ props.totalVisibleCount }} 座站点 · 封枪/故障/高频报错自动置顶{{ isSplitView ? ' · 点行联动地图，点「枪位」看 7 列矩阵' : ' · 点击进入 7 列枪位矩阵' }}
        </span>
      </div>

      <label class="ds-ov-sort-select" title="切换站点排序方式">
        <span>排序</span>
        <select
          :value="props.sortBy"
          aria-label="站点排序"
          @change="emit('update:sortBy', $event.target.value)"
        >
          <option v-for="s in SORT_MODES" :key="s.id" :value="s.id">{{ s.label }}</option>
        </select>
      </label>
    </div>

    <!-- 视图 S（默认）：异常优先紧凑列表 + 2D 高德站点地图双栏联动 -->
    <div
      v-if="isSplitView"
      class="ds-split-stage"
      :class="{ 'is-map-fs': props.mapFullscreen }"
    >
      <div v-if="!props.mapFullscreen" class="ds-split-list" role="list" aria-label="异常优先站点列表">
        <div v-if="props.pagedSnapshots.length === 0" class="ib-empty-plain">
          <strong>{{ emptyStateMeta.title }}</strong>
          <div v-if="emptyStateMeta.primaryLabel" class="ib-empty-acts">
            <button type="button" @click="handleEmptyPrimary">{{ emptyStateMeta.primaryLabel }}</button>
            <button v-if="emptyStateMeta.secondaryLabel" type="button" @click="handleEmptySecondary">
              {{ emptyStateMeta.secondaryLabel }}
            </button>
          </div>
        </div>
        <template v-else>
          <div
            v-for="{ snap, priority, nameInfo, reportHint } in pagedCardsWithCover"
            :key="snap.station.id"
            role="listitem"
            class="ds-split-row"
            :class="[
              `is-tone-${priority.badgeTone}`,
              { 'is-selected': (props.selectedStationId || activeSpatialFocus?.station?.id) === snap.station.id },
            ]"
            :data-station-id="snap.station.id"
            @click="emit('select-overview-station', snap.station.id)"
            @dblclick="emit('open-station', { stationId: snap.station.id, mode: 'bays' })"
          >
            <span class="ds-split-dot" :class="`is-${priority.badgeTone}`" aria-hidden="true"></span>
            <div class="ds-split-main">
              <div class="ds-split-top">
                <span class="ds-split-name" :title="nameInfo.full">{{ snap.station.name }}</span>
                <span class="ds-split-badge" :class="`is-${priority.badgeTone}`">
                  {{ priority.badgeText }}
                </span>
              </div>
              <div class="ds-split-sub ib-num">
                <span>空闲 {{ snap.idle }}/{{ snap.bays.length }}</span>
                <span v-if="reportHint" class="ds-split-rep" :title="reportHint.title">{{ reportHint.short }}</span>
                <span v-else-if="stationImpactOf(snap.station.id)?.reliability.longFactor < 1" class="ds-split-rep is-warn">
                  长期低可靠
                </span>
              </div>
            </div>
            <button
              type="button"
              class="ds-split-enter"
              title="进入 7 列枪位矩阵"
              @click.stop="emit('open-station', { stationId: snap.station.id, mode: 'bays' })"
            >
              枪位
            </button>
          </div>

          <div v-if="props.pagedSnapshots.length < props.totalVisibleCount" class="ds-split-more">
            <button type="button" class="ib-pill xs card-bg" @click="emit('load-more')">
              更多（{{ props.pagedSnapshots.length }}/{{ props.totalVisibleCount }}）
            </button>
          </div>
        </template>
      </div>

      <div class="ds-spatial-frame ds-split-map" :class="{ 'is-fs-box': props.mapFullscreen }">
        <InboxSpatialStage
          ref="spatialRef"
          mode="map"
          :is-overview="true"
          :focus-snapshot="activeSpatialFocus"
          :all-snapshots="props.allSnapshots"
          :stations="props.stations"
          :boundary-geojson="props.boundaryGeojson"
          :field-surveys="props.fieldSurveys"
          :plots="props.plots"
          :active-dispatch="props.activeDispatch"
          :open-fault-reports="props.openFaultReports"
          :bay-overrides-for3-d="props.bayOverridesFor3D"
          :map-layers="props.mapLayers"
          :map-fullscreen="props.mapFullscreen"
          :map-callout-hidden="props.mapCalloutHidden"
          :pending-fly-to="props.pendingFlyTo"
          :day-type="props.dayType"
          :active-hour="props.activeHour"
          :dark-theme="props.darkTheme"
          :operational-impact="props.operationalImpact"
          @select-station="sid => emit('select-overview-station', sid)"
          @enter-station="payload => emit('open-station', payload)"
          @fix-bay="payload => emit('fix-bay', payload)"
          @fix-cover="sid => emit('fix-cover', sid)"
          @open-survey="id => emit('open-survey', id)"
          @switch-to-3d="emit('update:gridMode', '3d')"
          @toggle-layer="key => emit('toggle-layer', key)"
          @toggle-fullscreen="emit('toggle-fullscreen')"
          @toggle-full-seal="payload => emit('toggle-full-seal', payload)"
          @open-state-control="payload => emit('open-state-control', payload)"
          @update:map-callout-hidden="val => emit('update:mapCalloutHidden', val)"
          @notify="msg => emit('notify', msg)"
        />
      </div>
    </div>

    <!-- 视图 A：2D 魏都区真实高德站点地图总览（与卡片/列表共享完全一致的外框与高度边界，不重排不嵌套） -->
    <div
      v-else-if="props.gridMode === 'map'"
      class="ds-spatial-frame"
      :class="{ 'is-fs-box': props.mapFullscreen }"
    >
      <InboxSpatialStage
        ref="spatialRef"
        mode="map"
        :is-overview="true"
        :focus-snapshot="activeSpatialFocus"
        :all-snapshots="props.allSnapshots"
        :stations="props.stations"
        :boundary-geojson="props.boundaryGeojson"
        :field-surveys="props.fieldSurveys"
        :plots="props.plots"
        :active-dispatch="props.activeDispatch"
        :open-fault-reports="props.openFaultReports"
        :bay-overrides-for3-d="props.bayOverridesFor3D"
        :map-layers="props.mapLayers"
        :map-fullscreen="props.mapFullscreen"
        :map-callout-hidden="props.mapCalloutHidden"
        :pending-fly-to="props.pendingFlyTo"
        :day-type="props.dayType"
        :active-hour="props.activeHour"
        :dark-theme="props.darkTheme"
        :operational-impact="props.operationalImpact"
        @select-station="sid => emit('select-overview-station', sid)"
        @enter-station="payload => emit('open-station', payload)"
        @fix-bay="payload => emit('fix-bay', payload)"
        @fix-cover="sid => emit('fix-cover', sid)"
        @open-survey="id => emit('open-survey', id)"
        @switch-to-3d="emit('update:gridMode', '3d')"
        @toggle-layer="key => emit('toggle-layer', key)"
        @toggle-fullscreen="emit('toggle-fullscreen')"
        @toggle-full-seal="payload => emit('toggle-full-seal', payload)"
        @open-state-control="payload => emit('open-state-control', payload)"
        @update:map-callout-hidden="val => emit('update:mapCalloutHidden', val)"
        @notify="msg => emit('notify', msg)"
      />
    </div>

    <!-- 视图 B：3D 魏都站网真实城市沙盘总览（与卡片/列表/2D 共享同一边界） -->
    <div v-else-if="props.gridMode === '3d'" class="ds-spatial-frame" :class="{ 'is-fs-box': props.mapFullscreen }">
      <InboxSpatialStage
        ref="spatialRef"
        mode="3d"
        :map-fullscreen="props.mapFullscreen"
        @toggle-fullscreen="emit('toggle-fullscreen')"
            :scene3d-scope="overview3dScope"
            :is-overview="true"
            :focus-snapshot="activeSpatialFocus"
            :all-snapshots="props.allSnapshots"
            :stations="props.stations"
            :boundary-geojson="props.boundaryGeojson"
            :field-surveys="props.fieldSurveys"
            :plots="props.plots"
            :active-dispatch="props.activeDispatch"
            :open-fault-reports="props.openFaultReports"
            :bay-overrides-for3-d="props.bayOverridesFor3D"
            :map-layers="props.mapLayers"
            :day-type="props.dayType"
            :active-hour="props.activeHour"
            :dark-theme="props.darkTheme"
            :operational-impact="props.operationalImpact"
            @update:scene3d-scope="val => { overview3dScope = val }"
            @select-station="sid => emit('select-overview-station', sid)"
            @enter-station="payload => emit('open-station', payload)"
            @fix-bay="payload => emit('fix-bay', payload)"
            @toggle-full-seal="payload => emit('toggle-full-seal', payload)"
            @open-state-control="payload => emit('open-state-control', payload)"
            @notify="msg => emit('notify', msg)"
          />
    </div>

    <!-- 视图 C：v13 充实型站点卡片墙（宽景封面 + 多异常角标 + 站型功率 + 黑白微缩枪位条 + 空闲/报错脚栏） -->
    <div v-else class="ib-ov-scroll">
      <div v-if="props.pagedSnapshots.length === 0" class="ib-empty-plain">
        <strong>{{ emptyStateMeta.title }}</strong>
        <div v-if="emptyStateMeta.primaryLabel" class="ib-empty-acts">
          <button type="button" @click="handleEmptyPrimary">{{ emptyStateMeta.primaryLabel }}</button>
          <button v-if="emptyStateMeta.secondaryLabel" type="button" @click="handleEmptySecondary">
            {{ emptyStateMeta.secondaryLabel }}
          </button>
        </div>
      </div>

      <template v-else>
        <!-- 视图 C1：横向列表排列（首字分色头像 + ≤6字站名悬停看全称 + 对齐参数/枪位条/状态 + 浅灰圆角外阴影） -->
        <div v-if="props.gridMode === 'list'" class="ib-list-stack" role="list" aria-label="站点列表视图">
          <button
            v-for="{ snap, avatar, nameInfo, reportHint } in pagedCardsWithCover"
            :key="snap.station.id"
            type="button"
            role="listitem"
            class="ib-list-row"
            :class="[cardToneClass(snap), { 'is-overview-selected': props.selectedStationId === snap.station.id }]"
            :data-station-id="snap.station.id"
            @click="emit('open-station', { stationId: snap.station.id, mode: 'bays' })"
          >
            <span
              class="ib-list-avatar"
              :class="`tone-${avatar.tone}`"
              :title="`${avatar.sceneLabel} · ${snap.station.kindLabel}`"
              aria-hidden="true"
            >
              {{ avatar.initial }}
            </span>

            <span class="ib-list-name-wrap" :title="nameInfo.full">
              <span class="ib-list-name">{{ nameInfo.short }}</span>
              <span v-if="nameInfo.truncated" class="ib-list-name-tip" role="tooltip">
                {{ nameInfo.full }}
              </span>
            </span>

            <span class="ib-list-type-col">
              <span class="ib-list-scene-tag">{{ avatar.sceneLabel }}</span>
              <span class="ib-list-kind-txt ib-num">
                {{ snap.station.kindLabel }} · {{ snap.station.maxKw ? `${snap.station.maxKw}kW` : `${snap.station.totalGuns}枪` }}
              </span>
            </span>

            <span class="ib-list-hours ib-num">
              {{ snap.station.openingHours ? (snap.station.openingHours === '00:00-24:00' ? '24h' : snap.station.openingHours) : '24h' }}
            </span>

            <span class="ib-list-bar-col">
              <span
                v-if="microBarCells(snap).length"
                class="ib-scard-micro-bar"
                :style="{ gridTemplateColumns: `repeat(${microBarCells(snap).length}, minmax(0, 1fr))` }"
                :title="microBarTitle(snap)"
              >
                <i
                  v-for="cell in microBarCells(snap)"
                  :key="cell.key"
                  :class="{ 'is-idle': cell.kind === 'idle', 'is-err': cell.kind === 'err' }"
                  :title="cell.tip"
                ></i>
              </span>
            </span>

            <span class="ib-list-idle ib-num">
              空闲 {{ snap.idle }}/{{ snap.bays.length }}
            </span>

            <span class="ib-list-status-col">
              <span
                v-if="reportHint"
                class="ib-list-report-hint"
                :title="reportHint.title"
              >{{ reportHint.short }}</span>
              <span
                v-for="bd in coverBadges(snap).filter(item => item.text !== '全站封停' && item.text !== '暂停开放').slice(0, 1)"
                :key="bd.text"
                class="ib-list-alert-pill"
                :class="bd.cls"
              >
                <i class="ib-cb-dot" aria-hidden="true"></i>
                <span>{{ bd.text }}</span>
              </span>
              <span
                v-if="stationImpactOf(snap.station.id)?.reliability.longFactor < 1"
                class="ib-scard-impact-pill is-chronic"
                title="长期设备分偏低，选址时核对备用站"
              >
                长期低可靠
              </span>
              <span
                v-else-if="stationImpactOf(snap.station.id)?.serviceLevel === 'outage'"
                class="ib-scard-impact-pill is-outage"
              >
                覆盖 -{{ stationImpactOf(snap.station.id).coverageLossPct }}%
              </span>
              <span v-else-if="snap.fullStationSealed" class="ib-scard-err-note">
                全站封停
              </span>
              <span v-else-if="snap.errorBays.length" class="ib-scard-err-note">
                {{ errBaysBrief(snap) }} 枪报错
              </span>
              <span v-else-if="snap.stationClosed" class="ib-scard-idle-state">
                暂停开放
              </span>
              <span v-else class="ib-scard-idle-state">
                {{ snap.idle > 0 ? '可用' : '满载' }}
              </span>
            </span>
          </button>
        </div>

        <!-- 视图 C2：站点卡片墙 -->
        <div v-else class="ib-gallery-grid">
          <button
            v-for="{ snap, cover, reportHint } in pagedCardsWithCover"
            :key="snap.station.id"
            type="button"
            class="ib-scard"
            :class="[cardToneClass(snap), { 'is-overview-selected': props.selectedStationId === snap.station.id }]"
            :data-station-id="snap.station.id"
            @click="emit('open-station', { stationId: snap.station.id, mode: 'bays' })"
          >
            <div class="ib-scard-cover" :class="[`is-light-${cover.lightingMode}`, { 'is-sat': cover.isSatellite }]">
              <img
                :key="`${snap.station.id}-${coverDisplayMode}-${cover.src}`"
                class="ib-cover-photo"
                :src="cover.src"
                :alt="cover.caption"
                :style="{ objectPosition: cover.objectPosition }"
                decoding="async"
                @error="ev => handleCoverError(ev, cover)"
              >
              <!-- 卫星航拍模式下按真实站点坐标落点的精准靶心 -->
              <span
                v-if="cover.isSatellite"
                class="ib-sat-pin"
                :style="{
                  left: `${cover.pinXPercent}%`,
                  top: `${cover.pinYPercent}%`,
                }"
                aria-hidden="true"
              ></span>
              <div class="ib-cover-scrim" aria-hidden="true"></div>

              <!-- 左上角克制异常角标（暗底微点，不与实景摄影抢焦点） -->
              <div v-if="coverBadges(snap).length" class="ib-cover-badges">
                <span
                  v-for="bd in coverBadges(snap)"
                  :key="bd.text"
                  class="ib-cover-badge"
                  :class="bd.cls"
                >
                  <i class="ib-cb-dot" aria-hidden="true"></i>
                  <span>{{ bd.text }}</span>
                </span>
              </div>

              <!-- 底部实景信息条（无多余胶囊边框，安静叠于暗角渐变上） -->
              <div class="ib-cover-bottom-bar">
                <span class="ib-cover-scene-chip">
                  <span>{{ cover.dataChip }}</span>
                </span>
                <span v-if="snap.station.openingHours" class="ib-cover-hours ib-num">
                  {{ snap.station.openingHours === '00:00-24:00' ? '24h' : snap.station.openingHours }}
                </span>
              </div>
            </div>

            <!-- 站点卡底：站名 + 克制参数文本 + 极细 4px 容量条 + 平静底栏 -->
            <div class="ib-scard-foot">
              <div class="ib-scard-row">
                <span class="ib-scard-name" :title="snap.station.name">{{ snap.station.name }}</span>
                <span class="ib-scard-kind ib-num">
                  {{ snap.station.kindLabel }} · {{ snap.station.maxKw ? `${snap.station.maxKw}kW` : `${snap.station.totalGuns}枪` }}
                </span>
              </div>

              <div
                v-if="microBarCells(snap).length"
                class="ib-scard-micro-bar"
                :style="{ gridTemplateColumns: `repeat(${microBarCells(snap).length}, minmax(0, 1fr))` }"
                :title="microBarTitle(snap)"
              >
                <i
                  v-for="cell in microBarCells(snap)"
                  :key="cell.key"
                  :class="{ 'is-idle': cell.kind === 'idle', 'is-err': cell.kind === 'err' }"
                  :title="cell.tip"
                ></i>
              </div>

              <span
                v-if="reportHint"
                class="ib-scard-report-hint"
                :title="reportHint.title"
              >{{ reportHint.short }}</span>

              <div class="ib-scard-meta">
                <span class="ib-scard-idle">空闲 {{ snap.idle }}/{{ snap.bays.length }}</span>
                <span
                  v-if="stationImpactOf(snap.station.id)?.reliability.longFactor < 1"
                  class="ib-scard-impact-pill is-chronic"
                  title="长期设备分偏低，选址时核对备用站"
                >
                  长期低可靠
                </span>
                <span
                  v-else-if="stationImpactOf(snap.station.id)?.serviceLevel === 'outage'"
                  class="ib-scard-impact-pill is-outage"
                >
                  覆盖 -{{ stationImpactOf(snap.station.id).coverageLossPct }}%
                </span>
                <span v-else-if="snap.fullStationSealed" class="ib-scard-err-note">
                  全站封停
                </span>
                <span v-else-if="snap.errorBays.length" class="ib-scard-err-note">
                  {{ errBaysBrief(snap) }} 枪报错
                </span>
                <span v-else-if="snap.stationClosed" class="ib-scard-idle-state">
                  暂停开放
                </span>
                <span v-else class="ib-scard-idle-state">
                  {{ snap.idle > 0 ? '可用' : '满载' }}
                </span>
              </div>
            </div>
          </button>
        </div>

        <div v-if="props.pagedSnapshots.length < props.totalVisibleCount" class="ib-load-more-row">
          <button type="button" class="ib-pill card-bg" @click="emit('load-more')">
            加载更多真实站点（已显示 {{ props.pagedSnapshots.length }} / {{ props.totalVisibleCount }} 站）
          </button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ib-overview-wrap {
  box-sizing: border-box;
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  gap: calc(11px * var(--ds-density, 1));
}

.ds-overview-card:not(.is-map-fs) {
  box-sizing: border-box;
  padding: calc(14px * var(--ds-density, 1)) calc(16px * var(--ds-density, 1));
  border-radius: var(--ds-radius-card, 14px);
  border: 1px solid var(--ds-border, var(--ib-border-hairline));
  background: var(--ds-surface-subtle, #edf1f7);
  border-color: var(--ds-border-strong, rgba(15, 23, 42, 0.2));
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.06), 0 12px 26px -8px rgba(15, 23, 42, 0.12);
}

.ib-overview-wrap.is-map-fs {
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
  gap: 0;
  padding: 0;
  border: 0;
  background: transparent;
  box-shadow: none;
}

.ds-ov-hd {
  flex: 0 0 50px;
  height: 50px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: nowrap;
  margin: calc(-14px * var(--ds-density, 1)) calc(-16px * var(--ds-density, 1)) 0;
  padding: 0 calc(16px * var(--ds-density, 1));
  background: color-mix(in srgb, var(--ds-accent, #2563eb) 6%, var(--ds-surface, #ffffff));
  border-bottom: 1px solid var(--ds-border-strong, rgba(15, 23, 42, 0.18));
  overflow: hidden;
}

.ds-ov-hd-left,
.ds-ov-hd-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  min-width: 0;
}

.ds-ov-hd-right {
  flex: none;
}

.ds-ov-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--ds-accent, #2563eb);
}

.ds-ov-title {
  margin: 0;
  font-size: calc(14px * var(--ds-font-scale, 1));
  font-weight: 650;
  color: var(--ds-text-1, var(--ib-text-primary));
  white-space: nowrap;
}

.ds-ov-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px solid var(--ds-border, var(--ib-border-hairline));
  background: var(--ds-surface-subtle, var(--ib-surface-subtle));
}

.ds-ov-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 25px;
  padding: 0 9px;
  border: 0;
  border-radius: calc(var(--ds-radius-control, 8px) - 2px);
  background: transparent;
  color: var(--ds-text-3, var(--ib-text-muted));
  font: inherit;
  font-size: calc(11.5px * var(--ds-font-scale, 1));
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
}

.ds-ov-seg-btn:hover {
  color: var(--ds-text-1, var(--ib-text-primary));
}

.ds-ov-seg-btn.on {
  background: var(--ds-surface, var(--ib-surface-card));
  color: var(--ds-text-1, var(--ib-text-primary));
  font-weight: 650;
  box-shadow: var(--ds-shadow-card, 0 1px 2px rgba(15, 23, 42, 0.08));
}

.ds-ov-switch {
  border: 1px solid var(--ds-border, var(--ib-border-hairline));
  --rs-h: 31px;
  --rs-pad: 9px;
  --rs-radius: var(--ds-radius-control, 8px);
  --rs-thumb-radius: calc(var(--ds-radius-control, 8px) - 2px);
  --rs-track: var(--ds-surface-subtle, var(--ib-surface-subtle));
  --rs-thumb: var(--ds-surface, var(--ib-surface-card));
  --rs-thumb-shadow: var(--ds-shadow-card, 0 1px 2px rgba(15, 23, 42, 0.08));
  --rs-ink: var(--ds-text-3, var(--ib-text-muted));
  --rs-ink-active: var(--ds-text-1, var(--ib-text-primary));
  --rs-hover-ink: var(--ds-text-1, var(--ib-text-primary));
  --rs-font: calc(11.5px * var(--ds-font-scale, 1));
  --rs-weight: 550;
  --rs-weight-active: 650;
}

.ds-ov-switch.is-icon-tab {
  --rs-ink-active: var(--ds-accent, #2563eb);
}

.ds-ov-cnt {
  font-style: normal;
  font-size: calc(10.5px * var(--ds-font-scale, 1));
  padding: 0 5px;
  border-radius: 999px;
  background: var(--ds-surface-subtle, rgba(24, 24, 27, 0.06));
  color: var(--ds-text-2, var(--ib-text-secondary));
}

.ds-ov-cnt.is-hot {
  background: var(--ds-danger-soft, rgba(220, 38, 38, 0.12));
  color: var(--ds-danger, #dc2626);
}

.ds-ov-fs-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 29px;
  padding: 0 10px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px solid color-mix(in srgb, var(--ds-accent, #2563eb) 36%, transparent);
  background: var(--ds-accent-soft, rgba(37, 99, 235, 0.09));
  color: var(--ds-accent, #2563eb);
  font: inherit;
  font-size: calc(12px * var(--ds-font-scale, 1));
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.ds-ov-fs-btn:hover {
  background: var(--ds-accent, #2563eb);
  color: #ffffff;
}

/* 两钮切换组（卡片⇄列表 / 2D⇄3D）+ 单钮封面切换 + 紧凑排序下拉 */
.ds-ov-pair {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px solid var(--ds-border-strong, var(--ib-border-strong));
  background: var(--ds-surface-subtle, var(--ib-surface-subtle));
}

.ds-ov-pair-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: calc(var(--ds-radius-control, 8px) - 2px);
  background: transparent;
  color: var(--ds-text-2, var(--ib-text-secondary));
  font: inherit;
  font-size: calc(12px * var(--ds-font-scale, 1));
  font-weight: 560;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease-out, color 140ms ease-out;
}

.ds-ov-pair-btn:hover {
  color: var(--ds-text-1, var(--ib-text-primary));
}

.ds-ov-pair-btn.on {
  background: var(--ds-surface, var(--ib-surface-card));
  color: var(--ds-accent, #2563eb);
  font-weight: 660;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.14);
}

.ds-ov-toggle-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px solid var(--ds-border-strong, var(--ib-border-strong));
  background: var(--ds-surface, var(--ib-surface-card));
  color: var(--ds-text-2, var(--ib-text-secondary));
  font: inherit;
  font-size: calc(11.5px * var(--ds-font-scale, 1));
  font-weight: 580;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 140ms ease-out, color 140ms ease-out, background-color 140ms ease-out;
}

.ds-ov-toggle-pill:hover {
  border-color: var(--ds-accent, #2563eb);
  color: var(--ds-text-1, var(--ib-text-primary));
}

.ds-ov-sort-select {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 8px 0 10px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px solid var(--ds-border-strong, var(--ib-border-strong));
  background: var(--ds-surface, var(--ib-surface-card));
  color: var(--ds-text-3, var(--ib-text-muted));
  font-size: calc(11.5px * var(--ds-font-scale, 1));
}

.ds-ov-sort-select select {
  border: 0;
  outline: none;
  background: transparent;
  color: var(--ds-text-1, var(--ib-text-primary));
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.ds-ov-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  flex: none;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px solid var(--ds-border-strong, var(--ib-border-strong));
  background: var(--ds-surface, var(--ib-surface-card));
  color: var(--ds-text-2, var(--ib-text-secondary));
  cursor: pointer;
  transition: border-color 140ms ease-out, background-color 140ms ease-out, color 140ms ease-out;
}

.ds-ov-icon-btn:hover {
  border-color: var(--ds-accent, #2563eb);
  color: var(--ds-text-1, var(--ib-text-primary));
}

.ds-ov-icon-btn.is-accent {
  border-color: color-mix(in srgb, var(--ds-accent, #2563eb) 38%, transparent);
  background: var(--ds-accent-soft, rgba(37, 99, 235, 0.1));
  color: var(--ds-accent, #2563eb);
}

.ds-ov-icon-btn.is-accent:hover {
  background: var(--ds-accent, #2563eb);
  color: #ffffff;
}

.ds-ov-pair-btn:focus {
  outline: none;
}

.ds-ov-pair-btn:focus-visible {
  outline: 1.5px solid var(--ds-accent, #2563eb);
  outline-offset: -1px;
}

.ds-spatial-frame {
  flex: 1 1 0%;
  min-height: 0;
  height: 0;
  display: flex;
  flex-direction: column;
  border-radius: var(--ds-radius-inner, 10px);
  overflow: hidden;
  border: 1px solid var(--ds-border, var(--ib-border-hairline));
}

.ds-spatial-frame.is-fs-box {
  border: 0;
  border-radius: var(--ib-radius-sidebar);
}

/* 次级低干扰按钮（卡片墙 / 3D 沙盘按需切换） */
.ds-ov-quiet-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px dashed var(--ds-border-strong, var(--ib-border-strong));
  background: transparent;
  color: var(--ds-text-3, var(--ib-text-muted));
  font-size: calc(11px * var(--ds-font-scale, 1));
  font-weight: 560;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 140ms ease-out, color 140ms ease-out, background-color 140ms ease-out;
}

.ds-ov-quiet-btn:hover {
  border-style: solid;
  border-color: var(--ds-accent, #2563eb);
  color: var(--ds-text-1, var(--ib-text-primary));
}

.ds-ov-quiet-btn.on {
  border-style: solid;
  border-color: color-mix(in srgb, var(--ds-accent, #2563eb) 42%, transparent);
  background: var(--ds-accent-soft, rgba(37, 99, 235, 0.1));
  color: var(--ds-accent, #2563eb);
}

/* 默认主视图：异常优先列表 + 2D 态势地图双栏 */
.ds-split-stage {
  flex: 1 1 0%;
  min-height: 0;
  height: 0;
  display: grid;
  grid-template-columns: minmax(216px, 43%) minmax(0, 1fr);
  gap: 10px;
}

.ds-split-stage.is-map-fs {
  display: flex;
  flex-direction: column;
}

.ds-split-list {
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 3px;
  scrollbar-width: thin;
}

.ds-split-row {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px 7px 9px;
  border-radius: 9px;
  border: 1px solid var(--ds-border, var(--ib-border-hairline));
  background: var(--ds-surface, var(--ib-surface-card));
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.ds-split-row:hover {
  border-color: var(--ds-border-strong, var(--ib-border-strong));
  background: var(--ib-surface-subtle, rgba(15, 23, 42, 0.03));
}

.ds-split-row.is-selected {
  border-color: var(--ds-accent, #2563eb);
  background: color-mix(in srgb, var(--ds-accent, #2563eb) 7%, var(--ds-surface, #ffffff));
}

.ds-split-row.is-tone-danger {
  border-left: 3px solid var(--ib-status-danger-dot, #dc2626);
}

.ds-split-row.is-tone-warn {
  border-left: 3px solid var(--ib-status-warn-dot, #d97706);
}

.ds-split-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex: none;
  background: var(--ib-status-ok-fill, #16a34a);
}

.ds-split-dot.is-danger { background: var(--ib-status-danger-dot, #dc2626); }
.ds-split-dot.is-warn { background: var(--ib-status-warn-dot, #d97706); }
.ds-split-dot.is-muted { background: var(--ib-text-muted, #94a3b8); }

.ds-split-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ds-split-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.ds-split-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  color: var(--ds-text-1, var(--ib-text-primary));
}

.ds-split-badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 650;
  white-space: nowrap;
  background: rgba(22, 163, 74, 0.12);
  color: #15803d;
}

.ds-split-badge.is-danger {
  background: rgba(220, 38, 38, 0.12);
  color: #b91c1c;
}

.ds-split-badge.is-warn {
  background: rgba(217, 119, 6, 0.14);
  color: #b45309;
}

.ds-split-badge.is-muted {
  background: rgba(100, 116, 139, 0.14);
  color: #475569;
}

.ds-split-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 10.5px;
  color: var(--ds-text-3, var(--ib-text-muted));
}

.ds-split-rep {
  color: #dc2626;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-split-rep.is-warn {
  color: #b45309;
}

.ds-split-enter {
  flex: none;
  height: 24px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--ds-border-strong, var(--ib-border-strong));
  background: transparent;
  color: var(--ds-text-2, var(--ib-text-secondary));
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}

.ds-split-enter:hover {
  border-color: var(--ds-accent, #2563eb);
  color: var(--ds-accent, #2563eb);
}

.ds-split-more {
  display: flex;
  justify-content: center;
  padding: 4px 0 6px;
}

.ds-split-map {
  height: 100%;
}

.ds-spatial-box:not(.is-fs-box) {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-radius: var(--ds-radius-control, 10px);
  overflow: hidden;
  border: 1px solid var(--ds-border, var(--ib-border-hairline));
}

.ib-head-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: nowrap;
  padding: 2px 2px 0;
}

.ib-cards-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 0 2px;
}

/* 卡片墙 / 列表独立滚动区：撑满头部以下全部高度，细滚动条不外溢 */
.ib-ov-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--ds-text-3, #8e929b) 32%, transparent) transparent;
  padding-right: 2px;
}

.ib-ov-scroll::-webkit-scrollbar { width: 6px; }
.ib-ov-scroll::-webkit-scrollbar-track { background: transparent; }
.ib-ov-scroll::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--ds-text-3, #8e929b) 28%, transparent);
  border-radius: 999px;
  border: 1px solid transparent;
  background-clip: content-box;
}
.ib-ov-scroll::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--ds-text-3, #8e929b) 48%, transparent);
  background-clip: content-box;
}

.ib-panel-hd {
  flex: none;
}

.ib-cards-toolbar-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}

.ib-cover-mode-hint {
  font-size: 12px;
  color: var(--ib-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-head-title {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: nowrap;
  min-width: 0;
}

.ib-head-title h1 {
  margin: 0;
  font-family: var(--ib-font-display);
  font-size: 24px;
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.15;
  color: var(--ib-text-primary);
  white-space: nowrap;
}

.ib-role-sync-chip {
  height: 27px;
  padding: 0 9px;
  border-radius: var(--ib-radius-control);
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-card);
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  cursor: pointer;
}

.ib-role-sync-chip:hover {
  border-color: var(--ib-border-strong);
  color: var(--ib-text-primary);
}

.ib-rsc-x {
  color: var(--ib-text-muted);
  font-size: 13px;
  line-height: 1;
}

.ib-sp {
  flex: 1;
}

.ib-spatial-tall {
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
}

.ib-panel-box.is-fs-box {
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  border: 0;
  background: transparent;
  box-shadow: none;
  border-radius: var(--ib-radius-sidebar);
}

.ib-panel-bd {
  box-sizing: border-box;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.ib-panel-bd.is-fs-bd {
  flex: 1 1 auto;
  min-height: 0;
  padding: 0;
  height: 100%;
}

.ib-spatial-tall.is-fs-tall {
  height: 100%;
  min-height: 0;
}

.ib-gallery-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: calc(11px * var(--ds-density, 1));
}

@container ibstage (max-width: 1220px) {
  .ib-gallery-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.ib-scard {
  position: relative;
  text-align: left;
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  border-radius: var(--ib-radius-card);
  box-shadow: var(--ib-shadow-card);
  padding: 8px 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  cursor: pointer;
  overflow: hidden;
  transition:
    border-color 150ms var(--ib-ease-out),
    transform 170ms var(--ib-ease-out),
    box-shadow 150ms var(--ib-ease-out);
}

.ib-scard:hover {
  border-color: var(--ib-border-strong);
  background: var(--ib-scard-hover-bg);
  transform: translateY(-2px);
  box-shadow: var(--ib-shadow-float);
}

.ib-scard-cover {
  position: relative;
  width: 100%;
  aspect-ratio: 2.05 / 1;
  border-radius: var(--ib-radius-inner);
  overflow: hidden;
  background: #141923;
}

.ib-scard-cover .ib-cover-photo {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 280ms var(--ib-ease-out), filter 240ms var(--ib-ease-out);
}

.ib-scard-cover.is-light-dusk .ib-cover-photo {
  filter: brightness(0.92) contrast(1.05) saturate(1.08) sepia(0.08);
}

.ib-scard-cover.is-light-night .ib-cover-photo {
  filter: brightness(0.78) contrast(1.10) saturate(1.04) hue-rotate(-8deg);
}

.ib-scard:hover .ib-scard-cover .ib-cover-photo {
  transform: scale(1.025);
}

.ib-cover-scrim {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(10, 14, 22, 0.16) 0%, transparent 40%, rgba(10, 14, 22, 0.72) 100%);
  pointer-events: none;
}

.ib-sat-pin {
  position: absolute;
  width: 10px;
  height: 10px;
  transform: translate(-50%, -50%);
  border-radius: 999px;
  background: #dc4c59;
  border: 1.8px solid #ffffff;
  box-shadow: 0 0 0 3px rgba(220, 76, 89, 0.28);
  pointer-events: none;
  z-index: 2;
}

.ib-cover-bottom-bar {
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  pointer-events: none;
  z-index: 2;
}

/* 原版 v13 雾化瓷白底部角标胶囊 */
.ib-cover-scene-chip {
  height: 22px;
  padding: 0 8px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-cover-pill-bg);
  color: var(--ib-cover-pill-text);
  border: 1px solid var(--ib-cover-pill-border);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  max-width: calc(100% - 58px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-cover-hours {
  height: 22px;
  padding: 0 7px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-cover-pill-bg);
  color: var(--ib-cover-time-text);
  border: 1px solid var(--ib-cover-pill-border);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  font-size: 12px;
  font-weight: 560;
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
  flex: none;
}

.ib-cover-badges {
  position: absolute;
  left: 8px;
  top: 8px;
  right: 8px;
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  pointer-events: none;
}

/* 原版 v13 柔和浅色雾化角标胶囊 */
.ib-cover-badge {
  height: 24px;
  padding: 0 9px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
  box-shadow: var(--ib-shadow-badge);
  font-size: 12px;
  font-weight: 680;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.ib-cover-badge.danger {
  background: var(--ib-status-danger-fill);
  color: var(--ib-on-danger);
  border: 1px solid var(--ib-border-hairline);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.ib-cover-badge.warn {
  background: var(--ib-status-warn-fill);
  color: var(--ib-on-warn);
  border: 1px solid var(--ib-border-hairline);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.ib-cover-badge.muted {
  background: var(--ib-cover-pill-bg);
  color: var(--ib-text-secondary);
  border: 1px solid var(--ib-cover-pill-border);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.ib-cb-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: currentColor;
  opacity: 0.72;
  flex: none;
}

.ib-scard-foot {
  padding: 0 4px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ib-scard-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ib-scard-name {
  font-family: var(--ib-font-display);
  font-size: 14.5px;
  font-weight: 720;
  letter-spacing: -0.015em;
  color: var(--ib-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-scard-kind {
  font-size: 12px;
  font-weight: 600;
  color: var(--ib-text-secondary);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-item);
  padding: 1px 7px;
  border-radius: var(--ib-radius-pill);
  white-space: nowrap;
  flex: none;
}

/* 原版 v13 8px 单色黑/白微缩枪位条（黑块空闲、白框非空闲、柔粉斜纹+顶部微点标注报错） */
.ib-scard-micro-bar {
  display: grid;
  gap: 3px;
  height: 8px;
  padding-top: 2px;
}

.ib-scard-micro-bar i {
  display: block;
  border-radius: 2.5px;
  background: var(--ib-mono-busy-fill);
  border: 1px solid var(--ib-mono-busy-border);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.ib-scard-micro-bar i.is-idle {
  background: var(--ib-mono-idle-fill);
  border-color: var(--ib-mono-idle-fill);
}

.ib-scard-micro-bar i.is-err {
  position: relative;
  background: repeating-linear-gradient(-45deg, var(--ib-mono-err-fill) 0 2.5px, var(--ib-mono-err-stripe) 2.5px 4.5px);
  border-color: var(--ib-mono-err-border);
  box-shadow: 0 1px 4px rgba(173, 102, 114, 0.28);
}

.ib-scard-micro-bar i.is-err::after {
  content: '';
  position: absolute;
  top: -4px;
  left: 50%;
  transform: translateX(-50%);
  width: 4px;
  height: 4px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-mono-err-border);
}

/* 底部回传表选中的事件所属站点：中左卡片墙/列表同步高亮 */
.ib-scard.is-overview-selected,
.ib-list-row.is-overview-selected {
  border-color: var(--ds-accent, var(--ib-accent, #2563eb));
  box-shadow: 0 0 0 1px var(--ds-accent, var(--ib-accent, #2563eb)), var(--ds-shadow-card, var(--ib-shadow-card, none));
}

/* 与底部回传表同步的新回传枪位提示 */
.ib-scard-report-hint,
.ib-list-report-hint {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  max-width: 100%;
  padding: 1px 7px;
  border-radius: var(--ib-radius-pill);
  border: 1px solid color-mix(in srgb, var(--ds-accent, #2563eb) 32%, transparent);
  background: var(--ds-accent-soft, rgba(37, 99, 235, 0.09));
  color: var(--ds-accent, #2563eb);
  font-size: 12px;
  font-weight: 640;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-list-report-hint {
  align-self: center;
  flex: 0 1 auto;
}

.ib-scard-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--ib-text-primary);
}

.ib-scard-idle {
  font-weight: 700;
  color: var(--ib-text-primary);
  font-variant-numeric: tabular-nums;
}

.ib-scard-idle-state {
  font-size: 12px;
  font-weight: 600;
  color: var(--ib-text-muted);
}

.ib-scard-impact-pill {
  padding: 1px 7px;
  border-radius: var(--ib-radius-pill);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-item);
  font-size: 12px;
  font-weight: 620;
  white-space: nowrap;
}

.ib-scard-impact-pill.is-chronic {
  background: var(--ib-status-violet-soft);
  color: var(--ib-status-violet);
}

.ib-scard-impact-pill.is-outage {
  background: var(--ib-status-danger-fill);
  color: var(--ib-on-danger);
}

.ib-scard-err-note {
  padding: 1px 7px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-status-danger-fill);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-item);
  color: var(--ib-on-danger);
  font-size: 12px;
  font-weight: 620;
  white-space: nowrap;
}

.ib-load-more-row {
  display: flex;
  justify-content: center;
  padding: 4px 0 8px;
}

/* 顶部四枚纯图标空间/布局视图切换钮（卡片 / 列表 / 2D / 3D） */
.ib-view-seg {
  position: relative;
  z-index: 2;
}

.ib-view-seg .ib-view-icon-btn {
  width: 38px;
  height: 34px;
  padding: 0;
  justify-content: center;
}

.ib-list-hint {
  font-size: 12px;
  color: var(--ib-text-muted);
  white-space: nowrap;
}

/* 横向列表排列：外边圆角 + 内部浅灰 + 外部阴影，支持悬停完整站名浮层不裁切 */
.ib-list-stack {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 2px 2px 6px;
}

.ib-list-row {
  position: relative;
  z-index: 1;
  width: 100%;
  text-align: left;
  display: grid;
  grid-template-columns: 36px 112px minmax(118px, 0.92fr) 50px minmax(110px, 1.05fr) 82px minmax(144px, 1.05fr);
  align-items: center;
  gap: 11px;
  padding: 10px 14px;
  border-radius: var(--ib-radius-card);
  background: color-mix(in srgb, var(--ib-surface-subtle) 82%, var(--ib-surface-card));
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-card);
  cursor: pointer;
  overflow: visible;
  transition:
    background-color 150ms var(--ib-ease-out),
    border-color 150ms var(--ib-ease-out),
    box-shadow 150ms var(--ib-ease-out),
    transform 160ms var(--ib-ease-out);
}

.ib-list-row:hover,
.ib-list-row:focus-within {
  z-index: 14;
  background: var(--ib-scard-hover-bg);
  border-color: var(--ib-border-strong);
  box-shadow: var(--ib-shadow-float);
  transform: translateY(-1px);
}

/* 名称首字圆形头像：按真实站型分配 6 组克制高对比色 */
.ib-list-avatar {
  width: 36px;
  height: 36px;
  border-radius: var(--ib-radius-pill);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--ib-font-display);
  font-size: 15px;
  font-weight: 760;
  line-height: 1;
  border: 1px solid transparent;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45);
  flex: none;
}

.ib-list-avatar.tone-hub {
  background: #dce7f7;
  color: #21497d;
  border-color: rgba(33, 73, 125, 0.16);
}

.ib-list-avatar.tone-super {
  background: #e7e1f8;
  color: #4d3584;
  border-color: rgba(77, 53, 132, 0.16);
}

.ib-list-avatar.tone-plaza {
  background: #daf0ee;
  color: #1b5c57;
  border-color: rgba(27, 92, 87, 0.16);
}

.ib-list-avatar.tone-roadside {
  background: #dceef7;
  color: #215472;
  border-color: rgba(33, 84, 114, 0.16);
}

.ib-list-avatar.tone-community {
  background: #ddf1e5;
  color: #1e5c3e;
  border-color: rgba(30, 92, 62, 0.16);
}

.ib-list-avatar.tone-underground {
  background: #f5ead6;
  color: #7a4f16;
  border-color: rgba(122, 79, 22, 0.18);
}

:global(:root[data-theme="dark"] .ib-list-avatar.tone-hub) {
  background: #1e314b;
  color: #9cc2f5;
  border-color: rgba(156, 194, 245, 0.22);
  box-shadow: none;
}

:global(:root[data-theme="dark"] .ib-list-avatar.tone-super) {
  background: #2f2648;
  color: #c9b8f5;
  border-color: rgba(201, 184, 245, 0.22);
  box-shadow: none;
}

:global(:root[data-theme="dark"] .ib-list-avatar.tone-plaza) {
  background: #1a3938;
  color: #8fdad3;
  border-color: rgba(143, 218, 211, 0.22);
  box-shadow: none;
}

:global(:root[data-theme="dark"] .ib-list-avatar.tone-roadside) {
  background: #1c3445;
  color: #93cde8;
  border-color: rgba(147, 205, 232, 0.22);
  box-shadow: none;
}

:global(:root[data-theme="dark"] .ib-list-avatar.tone-community) {
  background: #1c382a;
  color: #92ddb6;
  border-color: rgba(146, 221, 182, 0.22);
  box-shadow: none;
}

:global(:root[data-theme="dark"] .ib-list-avatar.tone-underground) {
  background: #3c2f1b;
  color: #ecc585;
  border-color: rgba(236, 197, 133, 0.22);
  box-shadow: none;
}

/* 站名列：限 6 字 + 省略号，悬停立即弹出完整站名浮标（首行向下弹防贴顶裁切） */
.ib-list-name-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
}

.ib-list-name {
  font-family: var(--ib-font-display);
  font-size: 14px;
  font-weight: 720;
  letter-spacing: -0.01em;
  color: var(--ib-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-list-name-tip {
  position: absolute;
  left: 0;
  bottom: calc(100% + 8px);
  z-index: 30;
  padding: 5px 10px;
  border-radius: var(--ib-radius-control);
  background: var(--ib-modal-surface, #fbfcfe);
  border: 1px solid var(--ib-border-strong);
  box-shadow: var(--ib-shadow-popover);
  color: var(--ib-text-primary);
  font-size: 12.5px;
  font-weight: 640;
  line-height: 1.35;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  transform: translateY(3px);
  transition: opacity 120ms var(--ib-ease-out), transform 120ms var(--ib-ease-out);
}

.ib-list-row:first-child .ib-list-name-tip {
  bottom: auto;
  top: calc(100% + 8px);
  transform: translateY(-3px);
}

.ib-list-name-wrap:hover .ib-list-name-tip,
.ib-list-row:hover .ib-list-name-tip,
.ib-list-row:focus-visible .ib-list-name-tip {
  opacity: 1;
  visibility: visible;
  transform: translateY(0);
}

.ib-list-type-col {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ib-list-scene-tag {
  font-size: 12px;
  font-weight: 640;
  color: var(--ib-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-list-kind-txt {
  font-size: 12px;
  color: var(--ib-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-list-hours {
  font-size: 12px;
  font-weight: 560;
  color: var(--ib-text-secondary);
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-list-bar-col {
  min-width: 0;
  display: flex;
  align-items: center;
}

.ib-list-bar-col .ib-scard-micro-bar {
  width: 100%;
  padding-top: 0;
}

.ib-list-idle {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ib-text-primary);
  text-align: right;
  white-space: nowrap;
}

.ib-list-status-col {
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  flex-wrap: nowrap;
}

.ib-list-alert-pill {
  height: 22px;
  padding: 0 7px;
  border-radius: var(--ib-radius-pill);
  font-size: 12px;
  font-weight: 620;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  border: 1px solid var(--ib-border-hairline);
}

.ib-list-alert-pill.danger {
  background: var(--ib-status-danger-fill);
  color: var(--ib-on-danger);
}

.ib-list-alert-pill.warn {
  background: var(--ib-status-warn-fill);
  color: var(--ib-on-warn);
}

.ib-list-alert-pill.muted {
  background: var(--ib-surface-card);
  color: var(--ib-text-secondary);
}

@container ibstage (max-width: 760px) {
  .ib-list-row {
    grid-template-columns: 34px 104px minmax(104px, 0.9fr) minmax(96px, 1fr) 74px minmax(112px, 0.95fr);
    gap: 8px;
    padding: 9px 11px;
  }
  .ib-list-hours {
    display: none;
  }
}
</style>
