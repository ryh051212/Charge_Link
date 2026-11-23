<script setup>
// 从 vue 导入组合式 API：
// - computed：定义依赖其他状态自动重新计算的计算属性
// - onBeforeUnmount：组件卸载前执行的清理钩子
// - onMounted：组件首次挂载到真实 DOM 后执行的生命周期钩子
// - ref：创建带 .value 的响应式状态容器
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
// 导入顶部导航栏子组件，负责渲染唯一的顶栏 div
import TopNavBar from './shared/layout/TopNavBar.vue'
// 导入左侧网格信息面板子组件，展示格内站点、参数属性与地区数据背景饼图
import GridInfoPanel from './features/map/components/GridInfoPanel.vue'
// 导入中间「需求地图」卡片组件，负责初始化 MapLibre 并加载高德标准底图
import DemandMapCard from './features/map/components/DemandMapCard.vue'
// 导入地图下方「24 小时需求曲线」面板（占满底部全宽，联动日型、四时段与选中六边形）
import HourlyDemandCurveCard from './features/map/components/HourlyDemandCurveCard.vue'
// 导入服务监控顶栏情景参数模型（车程阈值、分时路网情景、数据口径常量）
import {
  DEFAULT_TRAVEL_TIME_MIN,
  normalizeTravelTimeMinutes,
  resolveRoadTrafficScenario,
  SERVICE_DATA_SCOPE,
  TRAVEL_TIME_OPTIONS,
} from './features/service/models/serviceNav.js'
// 导入服务监控底部通栏「24 小时服务监控」曲线卡（已将 +1h 预测集成到曲线，不设独立右下角预测卡）
import ServiceHourlyCurveCard from './features/service/components/ServiceHourlyCurveCard.vue'
// 导入服务监控左上角「情景实况」卡片（当前负荷、+1h 预测与 24 小时开闭时段方格条）
import ServiceLiveStatusCard from './features/service/components/ServiceLiveStatusCard.vue'
// 导入服务监控小时与四时段双向映射工具
import {
  getTimePeriodHourRange,
  hourToTimePeriod,
} from './features/service/models/serviceHourlyCurve.js'

// 主导航模块字典：集中定义唯一键 key、显示文案 label、以及对应的地址栏 hash 路由
const NAV_TABS = [
  // 默认激活项：需求分析模块
  { key: 'demand', label: '需求分析', hash: '#/planning/overview' },
  // 第二个模块：服务监控（对应充电站服务分析）
  { key: 'monitoring', label: '服务监控', hash: '#/monitoring/stations' },
  // 第三个模块：新增选址分析
  { key: 'sites', label: '新增选址', hash: '#/planning/sites' },
]

// 日型筛选项字典：value 用于程序逻辑判断，label 用于界面中文展示
const DAY_TYPE_OPTIONS = [
  { value: 'weekday', label: '工作日' },
  { value: 'weekend', label: '周末' },
]

// 时段筛选项字典：按一天的时间顺序排列，后续可用于分时需求曲线联动
const TIME_OPTIONS = [
  { value: 'early_morning', label: '凌晨' },
  { value: 'morning', label: '上午' },
  { value: 'afternoon', label: '下午' },
  { value: 'night', label: '夜间' },
]

// 初始默认状态集中配置：保证页面首屏与点击「重置」按钮使用完全相同的基准值
const DEFAULT_STATE = {
  tab: 'demand',
  dayType: 'weekday',
  timePeriod: 'morning',
  travelTimeMinutes: DEFAULT_TRAVEL_TIME_MIN,
}

// 当前激活的导航模块 key（由 App.vue 统一持有，遵循单向数据流，后续供地图/图表共同读取）
const activeTab = ref(DEFAULT_STATE.tab)
// 当前选中的日型（默认工作日）
const dayType = ref(DEFAULT_STATE.dayType)
// 当前选中的时段（默认上午）
const timePeriod = ref(DEFAULT_STATE.timePeriod)
// 服务监控专用：当前选中的研究车程阈值（5 / 10 / 15 分钟，默认 10 分钟）
const travelTimeMinutes = ref(DEFAULT_STATE.travelTimeMinutes)
// 服务监控专用：当前聚焦小时（0~23），在左上角开闭时段方格、底部 24h 曲线与顶栏时段之间双向同步
const serviceActiveHour = ref(getTimePeriodHourRange(DEFAULT_STATE.timePeriod).defaultHour)
// 服务监控专用：点击「刷新」按钮递增的序号，供后续 S1–S4 面板监听重算或重载数据
const serviceRefreshCount = ref(0)
// 服务监控专用：「刷新」按钮的短暂视觉反馈状态与对应定时器句柄
const serviceRefreshing = ref(false)
let serviceRefreshTimer = null
// 右侧「分析设置」按钮的开关状态（true 表示已开启，false 表示关闭）
const settingsOpen = ref(false)
// 【① 跨组件核心状态】当前在地图（点击/自动定位）、搜索框或 Top 5 榜单中选中的六边形网格摘要（未选中时为 null），由 App.vue 统一持有
const selectedGrid = ref(null)
// 【② 子组件实例引用】持有 DemandMapCard 组件实例，用于通过 defineExpose 调用其 focusGrid / focusStation / retry* 方法
const demandMapRef = ref(null)
// 【③ 左侧面板实时上下文】接收 DemandMapCard 算好后上抛的快照、选中格详情、Top 5 榜单及加载/错误状态，再下发给 GridInfoPanel
const gridPanelContext = ref({})
// 服务监控地图上报的站点统计与当前选中站点上下文
const serviceMapContext = ref({
  mapLoaded: false,
  loading: false,
  error: '',
  counts: { total: 0, available: 0, unavailable: 0, review: 0, insideBoundary: 0, outsideBoundary: 0 },
  selectedStation: null,
})

// 计算属性：根据 activeTab 动态查找对应的 hash 字符串（如 '#/planning/overview'）
const currentRouteHash = computed(() => {
  // 在模块字典中查找 key 与当前 activeTab 相等的那一项
  const matched = NAV_TABS.find(tab => tab.key === activeTab.value)
  // 若找到则取其 hash；若意外未命中则回退到第一项默认 hash，防止界面出现 undefined
  return matched ? matched.hash : NAV_TABS[0].hash
})

// 服务监控派生情景：根据当前日型与时段自动计算路网情景标签（如「路网早高峰」）
const currentRoadScenario = computed(() => (
  resolveRoadTrafficScenario(dayType.value, timePeriod.value)
))

const currentDayTypeLabel = computed(() => (
  DAY_TYPE_OPTIONS.find(option => option.value === dayType.value)?.label || '工作日'
))

const currentTimePeriodLabel = computed(() => (
  TIME_OPTIONS.find(option => option.value === timePeriod.value)?.label || '上午'
))

// 从浏览器地址栏同步激活页签（用于初次打开带 hash 的链接，或用户点浏览器前进/后退）
function syncHashFromUrl() {
  // 读取当前浏览器 URL 中的 hash 部分（包含开头的 '#'）
  const hash = window.location.hash
  // 如果地址栏没有 hash，直接提前返回，保持现有默认状态
  if (!hash) return
  // 查找配置中是否有与该 hash 完全匹配的模块
  const matched = NAV_TABS.find(tab => tab.hash === hash)
  // 只有命中合法模块才更新 activeTab；未知 hash 会被安全忽略，不会污染状态
  if (matched) activeTab.value = matched.key
}

// 切换当前导航模块（响应子组件 TopNavBar 触发的 select-tab 事件）
function selectTab(tabKey) {
  // 先在字典里校验传入的 tabKey 是否存在
  const matched = NAV_TABS.find(tab => tab.key === tabKey)
  // 无效 key 直接提前返回，避免写入非法状态
  if (!matched) return
  // 更新响应式状态 activeTab，会立刻触发 currentRouteHash 重算与界面重新渲染
  activeTab.value = matched.key
  // 仅当浏览器当前 hash 与目标不一致时才压入历史记录，防止反复点同一页签产生冗余后退步骤
  if (window.location.hash !== matched.hash) {
    // 使用 pushState 修改地址栏 hash，不触发页面整体刷新
    window.history.pushState(null, '', matched.hash)
  }
}

// 更新日型筛选状态（响应子组件 change-day-type 事件）
function changeDayType(nextDayType) {
  dayType.value = nextDayType
}

// 更新时段筛选状态（响应子组件 change-time-period 事件）
function changeTimePeriod(nextPeriod) {
  timePeriod.value = nextPeriod
  if (hourToTimePeriod(serviceActiveHour.value) !== nextPeriod) {
    serviceActiveHour.value = getTimePeriodHourRange(nextPeriod).defaultHour
  }
}

// 同步服务监控精确小时（响应左上角开闭时段方格点击或底部 24h 曲线游标）
function changeServiceHour(nextHour) {
  const safeHour = Math.max(0, Math.min(23, Math.floor(Number(nextHour) || 0)))
  serviceActiveHour.value = safeHour
  const nextPeriod = hourToTimePeriod(safeHour)
  if (nextPeriod !== timePeriod.value) {
    timePeriod.value = nextPeriod
  }
}

// 清除服务监控地图当前选中的站点（切回全区情景汇总）
function clearServiceStation() {
  demandMapRef.value?.clearServiceStation?.()
}

// 更新服务监控车程阈值（响应子组件 change-travel-time 事件，仅允许 5 / 10 / 15 分钟）
function changeTravelTime(nextMinutes) {
  travelTimeMinutes.value = normalizeTravelTimeMinutes(nextMinutes)
}

// 触发服务监控刷新：递增刷新计数供后续 S1–S4 面板监听重载，并附带短暂视觉反馈与安全定时器清理
function refreshServiceView() {
  serviceRefreshCount.value += 1
  serviceRefreshing.value = true
  if (serviceRefreshTimer !== null) {
    window.clearTimeout(serviceRefreshTimer)
  }
  serviceRefreshTimer = window.setTimeout(() => {
    serviceRefreshing.value = false
    serviceRefreshTimer = null
  }, 450)
}

// 接收服务监控地图上报的站点供给统计与选中站点详情
function handleServiceMapContext(nextContext) {
  if (nextContext) {
    serviceMapContext.value = nextContext
  }
}

// 切换「分析设置」开关状态（响应子组件 toggle-settings 事件）
function toggleSettings() {
  settingsOpen.value = !settingsOpen.value
}

// 【步骤 A：统一收口网格选中态】更新当前选中的六边形网格
// 1. 触发来源：地图点击、搜索联想选中、Top 5 定位、取消按钮或改网格边长清理
// 2. 执行效果：写入 selectedGrid 后，Vue 自动把新的 :selected-grid 同步给 DemandMapCard（高亮+弹窗）和 GridInfoPanel（四卡详情）
function selectGrid(gridInfo) {
  selectedGrid.value = gridInfo || null
}

// 【步骤 B：接收空间计算结果】响应 DemandMapCard 的 panel-context-change 事件，把打包好的上下文存入 gridPanelContext 供左侧 GridInfoPanel 渲染
function handlePanelContextChange(nextContext) {
  gridPanelContext.value = nextContext || {}
}

// 【步骤 C1：左侧电站「定位」→ 地图飞行】调用 DemandMapCard 暴露的 focusStation，把视角飞到指定充电站坐标
function handleFocusStation(station) {
  demandMapRef.value?.focusStation(station)
}

// 【步骤 C2：左下角 Top 5 点击 → 选中并飞行】调用 DemandMapCard 暴露的 focusGrid，选中该高需求网格并飞往其中心
function handleFocusGrid(gridSummary) {
  demandMapRef.value?.focusGrid(gridSummary)
}

// 【步骤 C3：左侧错误「重试」→ 重拉 POI】调用 DemandMapCard 暴露的 retryPois 重新请求 /api/pois
function handleRetryPois() {
  demandMapRef.value?.retryPois()
}

// 【步骤 C4：左侧错误「重试」→ 重拉充电站】调用 DemandMapCard 暴露的 retryStations 重新请求 /api/stations
function handleRetryStations() {
  demandMapRef.value?.retryStations()
}

// 处理「导出分析」点击事件（当前阶段仅输出选中上下文到控制台用于调试验证）
function exportAnalysis() {
  // 待后续接入真实网格需求计算结果后，再在这里替换成导出 JSON/CSV 文件逻辑
  console.info('[ChargeLink] 导出分析占位触发', {
    activeTab: activeTab.value,
    dayType: dayType.value,
    timePeriod: timePeriod.value,
    selectedGridId: selectedGrid.value?.gridId || null,
  })
}

// 处理「重置」点击事件：恢复所有导航、筛选与选中网格状态到初始默认值
function resetFilters() {
  // 复用 selectTab 回到默认页签，确保 URL hash 也一起复位
  selectTab(DEFAULT_STATE.tab)
  // 恢复默认日型
  dayType.value = DEFAULT_STATE.dayType
  // 恢复默认时段与服务监控聚焦小时
  timePeriod.value = DEFAULT_STATE.timePeriod
  serviceActiveHour.value = getTimePeriodHourRange(DEFAULT_STATE.timePeriod).defaultHour
  // 恢复默认研究车程阈值（10 分钟）
  travelTimeMinutes.value = DEFAULT_STATE.travelTimeMinutes
  // 关闭设置按钮的激活态
  settingsOpen.value = false
  // 同步清空地图选中的网格高亮
  selectedGrid.value = null
}

// 生命周期钩子：组件首次挂载到页面 DOM 后执行
onMounted(() => {
  // 如果用户带了 #/monitoring/stations 这类网址进来，先把 activeTab 对齐到地址栏
  syncHashFromUrl()
  // 如果地址栏原本没有 hash，用 replaceState 补全默认 hash（不新增一条历史记录）
  if (!window.location.hash) {
    window.history.replaceState(null, '', currentRouteHash.value)
  }
  // 监听浏览器的 hashchange（pushState 不会触发它，但用户点浏览器的前进/后退或手动改 URL 会触发）
  window.addEventListener('hashchange', syncHashFromUrl)
})

// 生命周期钩子：组件即将从页面卸载销毁前执行
onBeforeUnmount(() => {
  // 移除挂载时注册的全局事件监听，防止内存泄漏或卸载后误触发回调
  window.removeEventListener('hashchange', syncHashFromUrl)
  // 清理服务监控刷新按钮可能尚未触发的定时器，避免组件卸载后悬空回调
  if (serviceRefreshTimer !== null) {
    window.clearTimeout(serviceRefreshTimer)
    serviceRefreshTimer = null
  }
})
</script>

<template>
  <!-- 顶部全局导航栏：在需求分析与服务监控之间按模块切换专属情景控件 -->
  <TopNavBar
    :active-tab="activeTab"
    :route-hash="currentRouteHash"
    :day-type="dayType"
    :time-period="timePeriod"
    :settings-open="settingsOpen"
    :nav-tabs="NAV_TABS"
    :day-type-options="DAY_TYPE_OPTIONS"
    :time-period-options="TIME_OPTIONS"
    :travel-time-minutes="travelTimeMinutes"
    :travel-time-options="TRAVEL_TIME_OPTIONS"
    :road-scenario="currentRoadScenario"
    :data-scope-label="SERVICE_DATA_SCOPE.label"
    :data-scope-note="SERVICE_DATA_SCOPE.note"
    :refreshing="serviceRefreshing"
    @select-tab="selectTab"
    @change-day-type="changeDayType"
    @change-time-period="changeTimePeriod"
    @change-travel-time="changeTravelTime"
    @refresh-service="refreshServiceView"
    @toggle-settings="toggleSettings"
    @export-analysis="exportAnalysis"
    @reset-filters="resetFilters"
  />

  <!-- 主工作区容器：左右两栏共享同一个 DemandMapCard 高德地图实例；切换需求分析/服务监控时仅按页签切换左栏、地图图层模式与底部曲线 -->
  <main class="workspace-shell">
    <div class="workspace-layout">
      <aside
        v-if="activeTab === 'monitoring'"
        class="service-sidebar-column"
        aria-label="服务监控左侧面板栏"
      >
        <ServiceLiveStatusCard
          :day-type="dayType"
          :active-hour="serviceActiveHour"
          :selected-station="serviceMapContext.selectedStation"
          @change-hour="changeServiceHour"
          @clear-station="clearServiceStation"
        />

        <section class="service-stage-card">
          <header class="service-preview-header">
            <div>
              <h2 class="service-preview-title">服务监控 · 情景参数同步</h2>
              <p class="service-preview-subtitle">
                后续将按 S1–S4 陆续接入「站点监控总览」「时段服务效能」与「监控告警」。
              </p>
            </div>
            <span class="service-preview-route">{{ currentRouteHash }}</span>
          </header>

          <dl class="service-state-list">
            <div class="service-state-row">
              <dt>日型与时段</dt>
              <dd>{{ currentDayTypeLabel }} · {{ currentTimePeriodLabel }}</dd>
            </div>
            <div class="service-state-row">
              <dt>路网情景标签</dt>
              <dd>{{ currentRoadScenario.label }}</dd>
            </div>
            <div class="service-state-row">
              <dt>研究车程阈值</dt>
              <dd>{{ travelTimeMinutes }} 分钟（可调）</dd>
            </div>
            <div class="service-state-row">
              <dt>站点图层统计</dt>
              <dd>
                共 {{ serviceMapContext.counts.total }} 处（可用 {{ serviceMapContext.counts.available }} · 非公开 {{ serviceMapContext.counts.unavailable }}）
              </dd>
            </div>
          </dl>

          <p class="service-preview-note">
            {{ SERVICE_DATA_SCOPE.note }}
          </p>
        </section>
      </aside>

      <GridInfoPanel
        v-else
        :day-type="dayType"
        :time-period="timePeriod"
        :selected-grid="selectedGrid"
        :panel-context="gridPanelContext"
        @change-time-period="changeTimePeriod"
        @focus-grid="handleFocusGrid"
        @focus-station="handleFocusStation"
        @retry-pois="handleRetryPois"
        @retry-stations="handleRetryStations"
      />

      <section class="center-map-column" aria-label="主地图与时间分析带区域">
        <DemandMapCard
          ref="demandMapRef"
          class="center-map-card"
          :active-tab="activeTab"
          :day-type="dayType"
          :time-period="timePeriod"
          :travel-time-minutes="travelTimeMinutes"
          :refresh-trigger="serviceRefreshCount"
          :selected-grid="selectedGrid"
          @select-grid="selectGrid"
          @panel-context-change="handlePanelContextChange"
          @service-map-context="handleServiceMapContext"
        />

        <!-- 通栏底部时间曲线：服务监控使用集成 +1h 推演的服务曲线，需求分析使用全宽 24 小时需求曲线 -->
        <ServiceHourlyCurveCard
          v-if="activeTab === 'monitoring'"
          :day-type="dayType"
          :time-period="timePeriod"
          :active-hour="serviceActiveHour"
          @change-hour="changeServiceHour"
          @change-time-period="changeTimePeriod"
        />

        <div v-else class="bottom-analysis-band" aria-label="24 小时需求曲线全宽分析带">
          <HourlyDemandCurveCard
            :day-type="dayType"
            :time-period="timePeriod"
            :selected-grid="selectedGrid"
            :grid-detail="gridPanelContext.gridDetail || null"
            @change-time-period="changeTimePeriod"
          />
        </div>
      </section>
    </div>
  </main>
</template>

<style scoped>
/* 满宽桌面容器：左右边距与 TopNavBar 严格一致，高度占满浏览器剩余可视区域，对齐四边边缘 */
.workspace-shell {
  width: 100%;
  flex: 1;
  min-height: 0;
  padding: 12px 24px 16px;
}

.workspace-layout {
  height: 100%;
  min-height: 0;
  display: grid;
  grid-template-columns: 376px minmax(0, 1fr);
  gap: 16px;
  align-items: stretch;
}

/* 中等桌面宽度（如 1280×800 / 1366×768）按比例收敛左栏宽度，保证地图与底部时间带齐平宽阔 */
@media (max-width: 1440px) {
  .workspace-layout {
    grid-template-columns: 348px minmax(0, 1fr);
    gap: 12px;
  }
}

/* 桌面窄屏（920~1120px）下同步收敛左右边距与左栏宽度，保持与 TopNavBar 边缘对齐 */
@media (max-width: 1120px) {
  .workspace-shell {
    padding: 10px 14px 14px;
  }

  .workspace-layout {
    grid-template-columns: 304px minmax(0, 1fr);
    gap: 10px;
  }
}

.center-map-column {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.center-map-card {
  flex: 1;
  min-height: 0;
  height: auto !important;
}

/* 地图下方全宽 24 小时需求曲线分析带 */
.bottom-analysis-band {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: stretch;
  flex-shrink: 0;
}

@media (max-height: 860px) {
  .center-map-column {
    gap: 8px;
  }
}

/* 服务监控左侧待接入状态栏与地图占位：底部已由通栏 ServiceHourlyCurveCard 承接（无右下角独立 1h 预测卡） */
.service-sidebar-column {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.service-stage-card {
  flex: 1;
  min-height: 0;
  padding: 16px 18px;
  border: 1px solid #dbe4ee;
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.05);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.service-preview-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.service-preview-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: #0f172a;
}

.service-preview-subtitle {
  margin: 5px 0 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: #64748b;
}

.service-preview-route {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid #cbd5e1;
  background: #f8fafc;
  font-family: var(--font-mono);
  font-size: 11px;
  color: #475569;
  white-space: nowrap;
  flex-shrink: 0;
}

.service-state-list {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.service-state-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #f8fafc;
}

.service-state-row dt {
  font-size: 12px;
  color: #64748b;
}

.service-state-row dd {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: #0f172a;
  text-align: right;
  max-width: 210px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.service-preview-note {
  margin: auto 0 0;
  padding-top: 10px;
  border-top: 1px solid #f1f5f9;
  font-size: 11.5px;
  line-height: 1.5;
  color: #64748b;
}
</style>
