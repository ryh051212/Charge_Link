<script setup>
import { computed, ref } from 'vue'

// 地图左下角动态图例组件：
// - setup 阶段默认折叠关闭（expanded = false），避免初始遮挡画布或与左侧浮窗重叠；
// - 地图 onMounted 并挂载数据源后接收图层真实状态值（mountedReady）；
// - 点击六边形或切换图层开关时，同步联动展示「当前画布正在显示的点位」及格内可见点位统计。

const props = defineProps({
  // 地图实例是否已在 onMounted 挂载完成
  mountedReady: {
    type: Boolean,
    default: false,
  },
  boundaryVisible: {
    type: Boolean,
    default: true,
  },
  hexGridVisible: {
    type: Boolean,
    default: true,
  },
  hexSideLengthM: {
    type: Number,
    default: 500,
  },
  // 当前选中六边形的可见点位摘要（仅统计当前画布开启显示的点位类型）
  selectedGridSummary: {
    type: Object,
    default: null,
  },
  stationsVisible: {
    type: Boolean,
    default: true,
  },
  stationTotalCount: {
    type: Number,
    default: 0,
  },
  hasUserLocation: {
    type: Boolean,
    default: false,
  },
  activePoiCategories: {
    type: Array,
    default: () => [],
  },
})

// setup 阶段初始化为 false（默认折叠关闭），由用户点击图例标题栏展开查看
const expanded = ref(false)

// 当前画布实际可见的 POI 分类数量（未开启 POI 总开关时父组件会传入空数组）
const visiblePoiCount = computed(() => props.activePoiCategories.length)

// 地图未挂载完成或所有图层都被关闭时隐藏整张图例卡片，避免出现空面板
const hasAnyLegendItem = computed(() => (
  props.mountedReady
  && (
    props.boundaryVisible
    || props.hexGridVisible
    || !!props.selectedGridSummary
    || props.stationsVisible
    || props.hasUserLocation
    || visiblePoiCount.value > 0
  )
))

// 折叠态胶囊右侧简明提示（如选中网格 ID）
const collapsedBadgeText = computed(() => {
  if (props.selectedGridSummary?.gridId) {
    return props.selectedGridSummary.gridId
  }
  return ''
})

// 切换左下角图例卡片的展开/折叠状态
function toggleExpanded() {
  expanded.value = !expanded.value
}
</script>

<template>
  <aside
    v-if="hasAnyLegendItem"
    class="map-legend-card"
    :class="{ 'is-collapsed': !expanded }"
    aria-label="地图图例"
  >
    <button
      type="button"
      class="legend-toggle-bar"
      :aria-expanded="expanded"
      :title="expanded ? '收起图例' : '展开图例'"
      @click="toggleExpanded"
    >
      <span class="legend-heading">
        <span>图例</span>
        <span v-if="!expanded && collapsedBadgeText" class="legend-collapsed-badge">
          {{ collapsedBadgeText }}
        </span>
      </span>
      <span class="legend-caret" aria-hidden="true">{{ expanded ? '▾' : '▸' }}</span>
    </button>

    <div v-if="expanded" class="legend-body">
      <ul class="legend-list">
        <li v-if="props.boundaryVisible" class="legend-item">
          <span class="symbol-boundary" aria-hidden="true"></span>
          <span class="item-label">魏都区研究边界</span>
        </li>

        <li v-if="props.hexGridVisible" class="legend-item">
          <svg class="symbol-hex" viewBox="0 0 16 14" aria-hidden="true">
            <polygon
              points="14,7 11,1.8 5,1.8 2,7 5,12.2 11,12.2"
              fill="rgba(45, 212, 191, 0.34)"
              stroke="#0f766e"
              stroke-width="1.3"
            />
          </svg>
          <span class="item-label">分析网格（{{ props.hexSideLengthM }} m）</span>
        </li>

        <li v-if="props.hexGridVisible" class="legend-item legend-heat-row">
          <span class="heat-caption">需求热力</span>
          <span class="heat-edge">低</span>
          <span class="heat-bar" aria-hidden="true"></span>
          <span class="heat-edge is-high">高</span>
        </li>

        <li v-if="props.selectedGridSummary" class="legend-item">
          <svg class="symbol-hex" viewBox="0 0 16 14" aria-hidden="true">
            <polygon
              points="14,7 11,1.8 5,1.8 2,7 5,12.2 11,12.2"
              fill="rgba(245, 158, 11, 0.28)"
              stroke="#d97706"
              stroke-width="1.7"
            />
          </svg>
          <span class="item-label">已选 {{ props.selectedGridSummary.gridId }} 与连线</span>
        </li>

        <li v-if="props.stationsVisible" class="legend-item">
          <span class="symbol-station-dot" aria-hidden="true"></span>
          <span class="item-label">
            充电站点{{ props.stationTotalCount > 0 ? `（${props.stationTotalCount}）` : '' }}
          </span>
        </li>

        <li v-if="props.hasUserLocation" class="legend-item">
          <span class="symbol-location-dot" aria-hidden="true"></span>
          <span class="item-label">当前位置</span>
        </li>
      </ul>

      <div v-if="visiblePoiCount > 0" class="legend-poi-group">
        <div class="legend-subhead">当前显示 POI</div>
        <div class="legend-poi-chips">
          <span
            v-for="cat in props.activePoiCategories"
            :key="cat.id"
            class="legend-poi-chip"
          >
            <i class="symbol-poi-dot" :style="{ backgroundColor: cat.color }" aria-hidden="true"></i>
            <span>{{ cat.label }}</span>
          </span>
        </div>
      </div>

      
      

      
    </div>
  </aside>
</template>

<style scoped>
.map-legend-card {
  position: absolute;
  left: 12px;
  bottom: 60px;
  z-index: 5;
  min-width: 156px;
  max-width: 220px;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.94);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
  backdrop-filter: blur(4px);
  overflow: hidden;
}

.map-legend-card.is-collapsed {
  min-width: 0;
}

.legend-toggle-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 5px 10px;
  border: none;
  background: transparent;
  font-size: 11.5px;
  font-weight: 600;
  color: #1e293b;
  cursor: pointer;
  text-align: left;
}

.legend-toggle-bar:hover {
  background: rgba(241, 245, 249, 0.8);
}

.legend-heading {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.legend-collapsed-badge {
  padding: 0 5px;
  border-radius: 999px;
  background: #fef3c7;
  color: #b45309;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.5;
}

.legend-caret {
  font-size: 10px;
  color: #64748b;
}

.legend-body {
  padding: 4px 10px 8px;
  border-top: 1px solid #e2e8f0;
}

.legend-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.legend-item {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  color: #334155;
  line-height: 1.3;
}

.symbol-boundary {
  width: 14px;
  height: 10px;
  border: 2px solid #0f766e;
  border-radius: 2px;
  background: rgba(15, 118, 110, 0.08);
  box-sizing: border-box;
  flex-shrink: 0;
}

.symbol-hex {
  width: 15px;
  height: 13px;
  flex-shrink: 0;
}

.symbol-station-dot {
  width: 10px;
  height: 10px;
  margin: 0 2.5px;
  border: 1.5px solid #ffffff;
  border-radius: 50%;
  background: #0284c7;
  box-shadow: 0 0 0 1px rgba(2, 132, 199, 0.35);
  box-sizing: border-box;
  flex-shrink: 0;
}

.symbol-location-dot {
  width: 10px;
  height: 10px;
  margin: 0 2.5px;
  border: 1.5px solid #ffffff;
  border-radius: 50%;
  background: #2563eb;
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.25);
  box-sizing: border-box;
  flex-shrink: 0;
}

.legend-poi-group,
.legend-selected-points {
  margin-top: 6px;
  padding-top: 5px;
  border-top: 1px dashed #e2e8f0;
}

.legend-subhead {
  margin-bottom: 4px;
  font-size: 10px;
  font-weight: 600;
  color: #64748b;
}

.legend-poi-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
}

.legend-poi-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  color: #334155;
}

.symbol-poi-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.selected-points-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 10.5px;
  color: #0f3548;
  font-variant-numeric: tabular-nums;
}

.legend-crs-note {
  margin-top: 6px;
  padding-top: 4px;
  border-top: 1px solid #f1f5f9;
  font-size: 10px;
  color: #64748b;
  letter-spacing: 0.01em;
}

.legend-heat-row {
  gap: 5px;
  padding-top: 2px;
}

.heat-caption {
  font-size: 10.5px;
  color: #475569;
  font-weight: 600;
}

.heat-edge {
  font-size: 10px;
  color: #64748b;
}

.heat-edge.is-high {
  color: #ea580c;
  font-weight: 600;
}

.heat-bar {
  width: 68px;
  height: 6px;
  border-radius: 999px;
  background: linear-gradient(90deg, #ccfbf1 0%, #2dd4bf 35%, #fbbf24 72%, #f97316 100%);
  border: 1px solid rgba(15, 23, 42, 0.08);
}
</style>
