<script setup>
import { computed, ref } from 'vue'
import {
  buildStationMicroBar,
  FALLBACK_PHOTO_SVG,
  INBOX_ROLES,
} from '../models/stationInboxModel.js'
import { resolveStationCoverWithAssets } from '../models/stationCoverAssets.js'
import InboxPageScopeSelect from './InboxPageScopeSelect.vue'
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
    default: 'cards', // 'cards' | 'map' | '3d'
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
      isFiltered: false,
      title: '暂无站点实况数据',
      desc: '充电站档案尚未加载完成，请稍后刷新或在通道与规则中核查连接。',
      primaryLabel: '',
      primaryAction: '',
      secondaryLabel: '',
    }
  }
  if (query) {
    return {
      isFiltered: true,
      title: `未找到包含「${query}」的站点`,
      desc: `当前共监控 ${totalStations} 座站点，可清空搜索词或重置全部条件。`,
      primaryLabel: '清空搜索',
      primaryAction: 'clear-search',
      secondaryLabel: (roleKey !== 'all' || props.activeChannel !== 'all') ? '重置全部筛选' : '',
    }
  }
  if (roleKey !== 'all') {
    return {
      isFiltered: true,
      title: `「${roleName}」筛选下无匹配站点`,
      desc: `右侧移动端信息流已锁定「${roleName}」视角，清除角色筛选可恢复站点列表。`,
      primaryLabel: `清除「${roleName}」筛选`,
      primaryAction: 'clear-role',
      secondaryLabel: props.activeChannel !== 'all' ? '查看全部站点' : '',
    }
  }
  if (props.activeChannel === 'abnormal') {
    return {
      isFiltered: false,
      title: '当前暂无异常站点',
      desc: `全部 ${totalStations} 座监控站点运行平稳，可切换查看全部站点实况。`,
      primaryLabel: '查看全部站点',
      primaryAction: 'show-all',
      secondaryLabel: '',
    }
  }
  return {
    isFiltered: true,
    title: `「${channelLabel}」下暂无匹配站点`,
    desc: `当前共有 ${totalStations} 座监控站点处于其他状态，可清除筛选恢复默认列表。`,
    primaryLabel: '清除筛选',
    primaryAction: 'reset',
    secondaryLabel: '',
  }
})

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

const COVER_DISPLAY_MODES = [
  { id: 'scene', label: '实景影像' },
  { id: 'satellite', label: '卫星航拍' },
]

const GRID_MODES = [
  { id: 'cards', label: '卡片墙' },
  { id: 'map', label: '2D 地图' },
  { id: '3d', label: '3D 站网' },
]

const SORT_MODES = [
  { id: 'fault', label: '异常优先' },
  { id: 'report', label: '回传量' },
  { id: 'name', label: '名称' },
]

const activeSpatialFocus = computed(() => {
  if (props.focusSnapshot) return props.focusSnapshot
  const topErr = (props.allSnapshots || []).find(s => s.fault > 0 || s.uploadIssues > 0 || s.blocked > 0)
  return topErr || props.pagedSnapshots[0] || props.allSnapshots[0] || null
})

function stationImpactOf(sid) {
  return props.operationalImpact?.stationImpactsById?.[sid] || null
}

const pagedCardsWithCover = computed(() => (
  (props.pagedSnapshots || []).map(snap => ({
    snap,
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
  if (snap.blocked > 0 || snap.queue > 0) return 'has-warn'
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
    class="ib-overview-wrap"
    :class="{ 'is-map-fs': props.mapFullscreen && props.gridMode === 'map', 'is-dark-view': props.darkTheme }"
  >
    <!-- 顶部栏：大标题 + 雾化范围选择胶囊 + 视图切换（卡片墙/2D地图/3D站网）+ 排序 -->
    <div v-if="!(props.mapFullscreen && props.gridMode === 'map')" class="ib-head-bar">
      <div class="ib-head-title">
        <h1>站点实况</h1>
        <InboxPageScopeSelect
          :model-value="props.activeChannel"
          :options="props.scopeOptions"
          aria-label="选择站点范围"
          @update:model-value="val => emit('update:activeChannel', val)"
        />
        <button
          v-if="props.activeRole !== 'all'"
          type="button"
          class="ib-role-sync-chip"
          title="点击清除右侧移动端角色筛选"
          @click="emit('clear-role')"
        >
          <InboxRoleIcon :role="props.activeRole" :size="12" />
          <span>按右侧「{{ INBOX_ROLES[props.activeRole]?.name || props.activeRole }}」筛选</span>
          <span class="ib-rsc-x" aria-hidden="true">×</span>
        </button>
      </div>
      <span class="ib-sp"></span>

      <div class="ib-seg" role="tablist" aria-label="总览空间视图切换">
        <button
          v-for="m in GRID_MODES"
          :key="m.id"
          type="button"
          role="tab"
          :aria-selected="props.gridMode === m.id"
          :class="{ on: props.gridMode === m.id }"
          @click="emit('update:gridMode', m.id)"
        >
          <svg v-if="m.id === 'cards'" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="1.8" y="1.8" width="4.2" height="4.2" rx="1.2" />
            <rect x="8" y="1.8" width="4.2" height="4.2" rx="1.2" />
            <rect x="1.8" y="8" width="4.2" height="4.2" rx="1.2" />
            <rect x="8" y="8" width="4.2" height="4.2" rx="1.2" />
          </svg>
          <svg v-else-if="m.id === 'map'" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M1.8 3.6 5 2.1l4 1.5 3.2-1.5v8.3L9 11.9l-4-1.5-3.2 1.5z" />
            <path d="M5 2.1v8.3M9 3.6v8.3" />
          </svg>
          <svg v-else width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M7 1.6 12.2 4.4v5.2L7 12.4 1.8 9.6V4.4z" />
            <path d="M7 7 12.2 4.4M7 7v5.4M7 7 1.8 4.4" />
          </svg>
          <span>{{ m.label }}</span>
        </button>
      </div>
    </div>

    <!-- 卡片墙工具条：实景/卫星切换 + 站点排序（去工程字段说明文案） -->
    <div v-if="props.gridMode === 'cards'" class="ib-cards-toolbar">
      <div class="ib-cards-toolbar-left">
        <div class="ib-seg" role="tablist" aria-label="封面影像来源切换">
          <button
            v-for="cm in COVER_DISPLAY_MODES"
            :key="cm.id"
            type="button"
            role="tab"
            :aria-selected="coverDisplayMode === cm.id"
            :class="{ on: coverDisplayMode === cm.id }"
            @click="coverDisplayMode = cm.id"
          >
            {{ cm.label }}
          </button>
        </div>
      </div>

      <div class="ib-seg" aria-label="站点排序">
        <button
          v-for="s in SORT_MODES"
          :key="s.id"
          type="button"
          :class="{ on: props.sortBy === s.id }"
          @click="emit('update:sortBy', s.id)"
        >
          {{ s.label }}
        </button>
      </div>
    </div>

    <!-- 视图 A：2D 魏都区真实高德站点地图总览 -->
    <section
      v-if="props.gridMode === 'map'"
      class="ib-panel-box"
      :class="{ 'is-fs-box': props.mapFullscreen }"
    >
      <div v-if="!props.mapFullscreen" class="ib-panel-hd">
        <h2>魏都区 2D 站网</h2>
        <span class="ib-sp"></span>
        <button type="button" class="ib-pill sm card-bg" @click="locateErrorOnOverviewMap">
          定位异常
        </button>
      </div>
      <div class="ib-panel-bd" :class="{ 'is-fs-bd': props.mapFullscreen }">
        <div class="ib-spatial-tall" :class="{ 'is-fs-tall': props.mapFullscreen }">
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
            @enter-station="({ stationId, mode }) => emit('open-station', { stationId, mode })"
            @fix-bay="payload => emit('fix-bay', payload)"
            @fix-cover="sid => emit('fix-cover', sid)"
            @open-survey="id => emit('open-survey', id)"
            @switch-to-3d="emit('update:gridMode', '3d')"
            @toggle-layer="key => emit('toggle-layer', key)"
            @toggle-fullscreen="emit('toggle-fullscreen')"
            @update:map-callout-hidden="val => emit('update:mapCalloutHidden', val)"
            @notify="msg => emit('notify', msg)"
          />
        </div>
      </div>
    </section>

    <!-- 视图 B：3D 魏都站网真实城市沙盘总览（进入直接 flyTo 最高优先级异常站点） -->
    <section v-else-if="props.gridMode === '3d'" class="ib-panel-box">
      <div class="ib-panel-hd">
        <h2>魏都区 3D 沙盘</h2>
        <span class="ib-sub">已直飞异常站点 · 点击立体充电站进入车位孪生</span>
        <span class="ib-sp"></span>
        <div class="ib-seg" role="tablist" aria-label="3D 视角尺度">
          <button
            type="button"
            role="tab"
            :aria-selected="overview3dScope === 'station'"
            :class="{ on: overview3dScope === 'station' }"
            @click="overview3dScope = 'station'; locateErrorOnOverviewMap()"
          >
            异常站近景
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="overview3dScope === 'city'"
            :class="{ on: overview3dScope === 'city' }"
            @click="overview3dScope = 'city'"
          >
            魏都全区
          </button>
        </div>
      </div>
      <div class="ib-panel-bd">
        <div class="ib-spatial-tall">
          <InboxSpatialStage
            ref="spatialRef"
            mode="3d"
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
            @enter-station="({ stationId, mode }) => emit('open-station', { stationId, mode })"
            @fix-bay="payload => emit('fix-bay', payload)"
            @notify="msg => emit('notify', msg)"
          />
        </div>
      </div>
    </section>

    <!-- 视图 C：v13 充实型站点卡片墙（宽景封面 + 多异常角标 + 站型功率 + 黑白微缩枪位条 + 空闲/报错脚栏） -->
    <template v-else>
      <div v-if="props.pagedSnapshots.length === 0" class="ib-panel-box">
        <div class="ib-empty">
          <span class="ib-empty-ico" aria-hidden="true">
            <svg v-if="emptyStateMeta.isFiltered" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2.5 4h13l-5 5.6v4.2l-3 1.4V9.6L2.5 4Z" />
            </svg>
            <svg v-else width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="9" cy="9" r="6" />
              <path d="m6.4 9.2 1.8 1.8 3.6-3.8" />
            </svg>
          </span>
          <strong class="ib-empty-title">{{ emptyStateMeta.title }}</strong>
          <span class="ib-empty-desc">{{ emptyStateMeta.desc }}</span>
          <div v-if="emptyStateMeta.primaryLabel" class="ib-empty-acts">
            <button type="button" class="ib-pill sm primary" @click="handleEmptyPrimary">
              {{ emptyStateMeta.primaryLabel }}
            </button>
            <button
              v-if="emptyStateMeta.secondaryLabel"
              type="button"
              class="ib-pill sm card-bg"
              @click="emit('reset-filters')"
            >
              {{ emptyStateMeta.secondaryLabel }}
            </button>
          </div>
        </div>
      </div>

      <template v-else>
        <div class="ib-gallery-grid">
          <button
            v-for="{ snap, cover } in pagedCardsWithCover"
            :key="snap.station.id"
            type="button"
            class="ib-scard"
            :class="cardToneClass(snap)"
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
                <span class="ib-scard-name">{{ snap.station.name }}</span>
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

              <div class="ib-scard-meta">
                <span class="ib-scard-idle">空闲 {{ snap.idle }}/{{ snap.bays.length }}</span>
                <span
                  v-if="stationImpactOf(snap.station.id)?.demandAffected"
                  class="ib-scard-impact-pill is-chronic"
                  :title="stationImpactOf(snap.station.id).demandReason"
                >
                  常障 {{ stationImpactOf(snap.station.id).sealCount }} 次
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
    </template>
  </div>
</template>

<style scoped>
.ib-overview-wrap {
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.ib-overview-wrap.is-map-fs {
  flex: 1;
  min-height: 0;
  height: 100%;
  gap: 0;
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
  height: calc(100vh - 282px);
  min-height: 390px;
}

.ib-panel-box.is-fs-box {
  flex: 1;
  min-height: 0;
  height: 100%;
  border: 0;
  background: transparent;
  box-shadow: none;
  border-radius: var(--ib-radius-sidebar);
}

.ib-panel-bd.is-fs-bd {
  flex: 1;
  min-height: 0;
  padding: 0;
  height: 100%;
}

.ib-spatial-tall.is-fs-tall {
  height: 100%;
  min-height: 100%;
}

.ib-gallery-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 13px;
}

@container ibstage (max-width: 660px) {
  .ib-gallery-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 11px;
  }
  .ib-head-title h1 {
    font-size: 21px;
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
</style>
