<script setup>
import { computed, ref } from 'vue'
import { getDistrictChargingDemandRadarData } from '../models/gridDemand.js'

// 地图右下「时段功能区需求」大视野雷达图卡片（位于地图下方分析带右侧，与「24 小时需求曲线」并排齐平）：
// - 展示「凌晨 / 上午 / 下午 / 夜间」四个时段 × 五类功能区的充电车辆需求（单位：百辆）；
// - 五条轴外侧直接呈现功能区名称与当前聚焦时段数值，放大五边形主体占比，右侧收纳紧凑四时段切换条与合计卡。

const props = defineProps({
  dayType: {
    type: String,
    default: 'weekday',
  },
  timePeriod: {
    type: String,
    default: 'morning',
  },
})

const emit = defineEmits(['change-time-period'])

// hoveredPeriodId：鼠标悬停图例或五边形时临时预览的时段 ID（空字符串表示跟随全局 props.timePeriod）
const hoveredPeriodId = ref('')

// 【① 读取雷达图数据】随顶栏 dayType（工作日/周末）切换重新获取四时段 × 五类功能区需求（单位：百辆）
const radarData = computed(() => getDistrictChargingDemandRadarData(props.dayType))

// 【② 当前高亮时段】优先显示悬停预览时段，否则跟随顶栏选中的 props.timePeriod
const activePeriodId = computed(() => hoveredPeriodId.value || props.timePeriod || 'morning')

// 【③ 当前高亮时段序列详情】用于五轴实时数值标注与右侧合计展示
const activeSeries = computed(() => (
  radarData.value.series.find(item => item.id === activePeriodId.value)
  || radarData.value.series[0]
))

// 紧致宽敞的正五边形几何参数（viewBox="0 0 284 226"，五边形外接圆直径 160，留足「公共服务」等文字与数值边距）
const CX = 142
const CY = 120
const RADIUS = 80

// 【④ 极坐标转平面坐标】把第 axisIndex 条轴（从正上方 -90° 起每 72° 一条）与占比 ratio 换算为 SVG (x, y)
function getAxisPoint(axisIndex, ratio) {
  const angle = ((-90 + axisIndex * 72) * Math.PI) / 180
  return {
    x: CX + RADIUS * ratio * Math.cos(angle),
    y: CY + RADIUS * ratio * Math.sin(angle),
  }
}

// 【⑤ 刻度同心五边形】生成 3 / 6 / 9 / 12 百辆四圈参考网格（外圈微着色增强视觉体量）
const ringPolygons = computed(() => (
  radarData.value.ringTicks.map((tick, index, list) => {
    const ratio = tick / radarData.value.maxValueHundreds
    const pts = radarData.value.axes.map((_, idx) => {
      const p = getAxisPoint(idx, ratio)
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`
    })
    return {
      tick,
      isOuter: index === list.length - 1,
      isEven: index % 2 === 1,
      pointsAttr: pts.join(' '),
      labelPos: getAxisPoint(0, ratio),
    }
  })
))

// 【⑥ 五条放射轴线与外圈双行标签坐标（功能区名 + 当前聚焦时段数值）】
const axisSpokes = computed(() => {
  const activePoints = activeSeries.value?.points || []
  return radarData.value.axes.map((axis, idx) => {
    const outer = getAxisPoint(idx, 1)
    const pt = activePoints[idx]
    const valueText = pt ? pt.valueHundreds.toFixed(1) : '—'

    let lx = outer.x
    let nameY = outer.y
    let valY = outer.y
    let textAnchor = 'middle'

    if (idx === 0) {
      // 正上方：居住
      lx = CX
      nameY = 16
      valY = 29
      textAnchor = 'middle'
    } else if (idx === 1) {
      // 右上：工作
      lx = outer.x + 8
      nameY = outer.y - 3
      valY = outer.y + 11
      textAnchor = 'start'
    } else if (idx === 2) {
      // 右下：购物
      lx = outer.x + 7
      nameY = outer.y + 9
      valY = outer.y + 23
      textAnchor = 'start'
    } else if (idx === 3) {
      // 左下：休闲
      lx = outer.x - 7
      nameY = outer.y + 9
      valY = outer.y + 23
      textAnchor = 'end'
    } else {
      // 左上：公共服务
      lx = outer.x - 8
      nameY = outer.y - 3
      valY = outer.y + 11
      textAnchor = 'end'
    }

    return {
      ...axis,
      x2: outer.x,
      y2: outer.y,
      lx,
      nameY,
      valY,
      valueText,
      textAnchor,
    }
  })
})

// 【⑦ 组装四时段多边形并置顶高亮项】非当前时段放底层、聚焦时段最后绘制叠于最上层
const orderedSeries = computed(() => {
  const maxVal = radarData.value.maxValueHundreds
  const mapped = radarData.value.series.map(series => {
    const vertices = series.points.map((pt, idx) => {
      const ratio = Math.min(1, Math.max(0, pt.valueHundreds / maxVal))
      const coord = getAxisPoint(idx, ratio)
      return {
        ...pt,
        x: coord.x,
        y: coord.y,
      }
    })
    return {
      ...series,
      isFocused: series.id === activePeriodId.value,
      vertices,
      pointsAttr: vertices.map(v => `${v.x.toFixed(1)},${v.y.toFixed(1)}`).join(' '),
    }
  })

  return [
    ...mapped.filter(item => !item.isFocused),
    ...mapped.filter(item => item.isFocused),
  ]
})

// 四时段最大总量，用于右侧四时段切换按钮内嵌迷你占比条等比归一化
const maxPeriodTotal = computed(() => (
  Math.max(1, ...radarData.value.series.map(item => item.totalHundreds || 0))
))
</script>

<template>
  <section class="floating-card radar-card" aria-label="不同时间段与功能区充电车辆需求雷达图">
    <header class="radar-head">
      <div class="radar-head-left">
        <h2 class="radar-title">时段功能区需求</h2>
        <span class="radar-day-pill">{{ radarData.dayTypeLabel }}</span>
      </div>
      <span class="radar-unit-pill">单位：{{ radarData.unitLabel }}</span>
    </header>

    <div class="radar-body">
      <div class="radar-svg-wrap">
        <svg
          class="radar-svg"
          viewBox="0 0 284 226"
          preserveAspectRatio="xMidYMid meet"
          role="img"
          :aria-label="`${radarData.dayTypeLabel}各时段不同功能区充电车辆需求雷达图（单位：百辆）`"
        >
          <defs>
            <radialGradient
              v-for="series in radarData.series"
              :id="`radar-fill-${series.id}`"
              :key="`rgrad-${series.id}`"
              cx="50%"
              cy="52%"
              r="54%"
            >
              <stop offset="0%" :stop-color="series.color" stop-opacity="0.46" />
              <stop offset="100%" :stop-color="series.color" stop-opacity="0.16" />
            </radialGradient>
          </defs>

          <!-- 从外到内铺一层极浅网格底，增强大雷达主体视觉体量 -->
          <polygon
            v-for="ring in [...ringPolygons].reverse()"
            :key="`ring-${ring.tick}`"
            :points="ring.pointsAttr"
            class="radar-ring"
            :class="{ 'is-outer': ring.isOuter, 'is-even': ring.isEven }"
          />

          <line
            v-for="spoke in axisSpokes"
            :key="`spoke-${spoke.id}`"
            :x1="CX"
            :y1="CY"
            :x2="spoke.x2"
            :y2="spoke.y2"
            class="radar-spoke"
          />

          <g v-for="series in orderedSeries" :key="series.id">
            <polygon
              :points="series.pointsAttr"
              :fill="series.isFocused ? `url(#radar-fill-${series.id})` : series.color"
              :fill-opacity="series.isFocused ? 1 : 0.05"
              :stroke="series.color"
              :stroke-width="series.isFocused ? 2.6 : 1.2"
              :stroke-opacity="series.isFocused ? 0.98 : 0.45"
              :stroke-dasharray="series.isFocused ? 'none' : '3 2'"
              class="radar-polygon"
              @mouseenter="hoveredPeriodId = series.id"
              @mouseleave="hoveredPeriodId = ''"
              @click="emit('change-time-period', series.id)"
            >
              <title>{{ series.label }}（合计 {{ series.totalHundreds.toFixed(1) }} 百辆）</title>
            </polygon>

            <template v-if="series.isFocused">
              <circle
                v-for="v in series.vertices"
                :key="`dot-${series.id}-${v.categoryId}`"
                :cx="v.x"
                :cy="v.y"
                r="4"
                :fill="series.color"
                stroke="#ffffff"
                stroke-width="1.5"
              >
                <title>{{ series.label }} · {{ v.categoryLabel }}：{{ v.valueHundreds.toFixed(2) }} 百辆（{{ v.vehicles }} 辆）</title>
              </circle>
            </template>
          </g>

          <!-- 同心五边形刻度数值（3 / 6 / 9 / 12） -->
          <text
            v-for="ring in ringPolygons"
            :key="`tick-${ring.tick}`"
            :x="CX + 4"
            :y="ring.labelPos.y + 3.5"
            class="radar-tick-text"
          >
            {{ ring.tick }}
          </text>

          <!-- 五轴功能区名称 + 当前聚焦时段精确百辆读数 -->
          <g v-for="spoke in axisSpokes" :key="`lbl-${spoke.id}`">
            <text
              :x="spoke.lx"
              :y="spoke.nameY"
              :text-anchor="spoke.textAnchor"
              class="radar-axis-label"
            >
              {{ spoke.label }}
            </text>
            <text
              :x="spoke.lx"
              :y="spoke.valY"
              :text-anchor="spoke.textAnchor"
              class="radar-axis-value"
              :style="{ fill: activeSeries.color }"
            >
              {{ spoke.valueText }}
            </text>
          </g>
        </svg>
      </div>

      <div class="radar-side-panel">
        <div class="radar-legend-list" role="list" aria-label="四时段雷达系列图例">
          <button
            v-for="series in radarData.series"
            :key="`leg-${series.id}`"
            type="button"
            class="radar-legend-chip"
            :class="{
              'is-active': series.id === activePeriodId,
              'is-nav-current': series.id === props.timePeriod,
            }"
            @mouseenter="hoveredPeriodId = series.id"
            @mouseleave="hoveredPeriodId = ''"
            @focus="hoveredPeriodId = series.id"
            @blur="hoveredPeriodId = ''"
            @click="emit('change-time-period', series.id)"
          >
            <span
              class="legend-bar-fill"
              :style="{
                width: `${Math.max(12, (series.totalHundreds / maxPeriodTotal) * 100)}%`,
                backgroundColor: series.color,
              }"
              aria-hidden="true"
            ></span>
            <span class="legend-chip-left">
              <i class="legend-dot" :style="{ backgroundColor: series.color }" aria-hidden="true"></i>
              <span>{{ series.label }}</span>
            </span>
            <strong class="legend-chip-val">{{ series.totalHundreds.toFixed(1) }}</strong>
          </button>
        </div>

        <div class="radar-total-pill">
          <span class="total-label">{{ activeSeries.label }}合计</span>
          <strong class="total-num" :style="{ color: activeSeries.color }">
            {{ activeSeries.totalHundreds.toFixed(1) }}
            <small>{{ radarData.unitLabel }}</small>
          </strong>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.floating-card {
  height: 100%;
  min-height: 0;
  padding: 10px 13px 9px;
  background: #ffffff;
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 14px;
  box-shadow: 0 4px 18px -4px rgba(15, 23, 42, 0.07), 0 1px 3px rgba(15, 23, 42, 0.04);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.radar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-shrink: 0;
}

.radar-head-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.radar-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: #0f172a;
  white-space: nowrap;
}

.radar-day-pill,
.radar-unit-pill {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}

.radar-day-pill {
  background: #f1f5f9;
  color: #475569;
}

.radar-unit-pill {
  background: #ecfdf5;
  color: #0f766e;
}

/* 左侧雷达图独占主体空间（70%+），右侧收紧为精致四时段快捷切换列 */
.radar-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 124px;
  gap: 8px;
  align-items: stretch;
}

.radar-svg-wrap {
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.radar-svg {
  width: 100%;
  height: 100%;
  max-height: 224px;
  display: block;
}

.radar-ring {
  fill: #ffffff;
  stroke: #dce5ef;
  stroke-width: 1.05;
}

.radar-ring.is-even {
  fill: #f8fafc;
}

.radar-ring.is-outer {
  fill: #f8fafc;
  stroke: #cbd5e1;
  stroke-width: 1.25;
}

.radar-spoke {
  stroke: #dce5ef;
  stroke-width: 1;
}

.radar-polygon {
  cursor: pointer;
  transition: fill-opacity 0.16s ease, stroke-width 0.16s ease, stroke-opacity 0.16s ease;
}

.radar-tick-text {
  font-size: 9px;
  font-weight: 600;
  fill: #94a3b8;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.radar-axis-label {
  font-size: 11.5px;
  font-weight: 700;
  fill: #1e293b;
  pointer-events: none;
}

.radar-axis-value {
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.radar-side-panel {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 7px;
  min-width: 0;
}

.radar-legend-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.radar-legend-chip {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  width: 100%;
  height: 26px;
  padding: 0 8px;
  border: 1px solid #eef2f6;
  border-radius: 7px;
  background: #f8fafc;
  font-size: 11.5px;
  font-weight: 500;
  color: #475569;
  cursor: pointer;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.legend-bar-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: 7px;
  opacity: 0.13;
  pointer-events: none;
  transition: width 0.25s ease, opacity 0.14s ease;
}

.radar-legend-chip.is-active .legend-bar-fill {
  opacity: 0.22;
}

.radar-legend-chip.is-nav-current {
  border-color: #cbd5e1;
}

.radar-legend-chip.is-active {
  background: #ffffff;
  border-color: #0f766e;
  color: #0f172a;
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}

.legend-chip-left {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.legend-chip-val {
  position: relative;
  font-size: 11.5px;
  font-weight: 700;
  color: #334155;
}

.radar-legend-chip.is-active .legend-chip-val {
  color: #0f766e;
}

.legend-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.radar-total-pill {
  padding: 6px 8px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  font-variant-numeric: tabular-nums;
}

.total-label {
  font-size: 10px;
  font-weight: 600;
  color: #64748b;
}

.total-num {
  font-size: 15px;
  font-weight: 800;
  line-height: 1.2;
}

.total-num small {
  margin-left: 2px;
  font-size: 10.5px;
  font-weight: 600;
  color: #64748b;
}

@media (max-width: 1440px), (max-height: 860px) {
  .floating-card {
    padding: 7px 10px;
    gap: 3px;
  }

  .radar-title {
    font-size: 12.5px;
  }

  .radar-day-pill,
  .radar-unit-pill {
    font-size: 10px;
    padding: 1px 6px;
  }

  .radar-body {
    grid-template-columns: minmax(0, 1fr) 108px;
    gap: 6px;
  }

  .radar-svg {
    max-height: 162px;
  }

  .radar-side-panel {
    gap: 4px;
  }

  .radar-legend-list {
    gap: 3px;
  }

  .radar-legend-chip {
    height: 21px;
    padding: 0 6px;
    font-size: 10.5px;
  }

  .legend-chip-val {
    font-size: 10.5px;
  }

  .radar-total-pill {
    padding: 4px 6px;
  }

  .total-label {
    font-size: 9.5px;
  }

  .total-num {
    font-size: 13px;
  }
}
</style>
