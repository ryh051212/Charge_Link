<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useResizableCard } from '../composables/useResizableCard.js'
import { buildServiceLiveStatusSnapshot } from '../models/serviceLiveStatus.js'

// 左上角「实时实况 / 情景实况」卡片（按参考图设计，支持拖拉大小与内容等比缩放）：
// 1. 顶部纯白细线标题栏：站名 · 实时实况 + 复合状态徽标（在服 · 高负荷 / 平稳 / 闭站）+ 单站关闭 ×；
// 2. 枪位状态与车辆充电情况：快充 DC（6 槽闪电格）与慢充 AC（4 槽同心圆格）按当前负荷比例点亮在充枪位，并展示 [N]枪·[kW] 与「待接实时流」；
// 3. 紧凑单行「开闭」24 小时可点击方格条 + 底部「入口：[道路] · [元/度]」与「点击查看入口」导视图弹窗按钮；
// 4. 右下角拖拽手柄可调节卡片宽高，内部字体、枪位格与内边距随 --card-scale 自适应缩放。

const props = defineProps({
  dayType: {
    type: String,
    default: 'weekday',
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  selectedStation: {
    type: Object,
    default: null,
  },
  stations: {
    type: Array,
    default: () => [],
  },
})

const emit = defineEmits(['change-hour', 'clear-station', 'resize-width'])

const cardRef = ref(null)
const {
  isResizing,
  resizableStyle,
  startResize,
  resetSize,
} = useResizableCard({
  cardRef,
  baseWidth: 348,
  baseHeight: 170,
  minHeight: 128,
  maxHeight: 340,
  onResizeWidth: width => emit('resize-width', width),
})

const snapshot = computed(() => buildServiceLiveStatusSnapshot({
  dayType: props.dayType,
  activeHour: props.activeHour,
  selectedStation: props.selectedStation,
  stations: props.stations,
}))

// 「点击查看入口」导视占位图弹窗状态
const entryPreviewOpen = ref(false)

const entryPreviewStationName = computed(() => {
  if (snapshot.value.scope === 'station' && props.selectedStation?.name) {
    return props.selectedStation.name
  }
  return '魏都区公共充电站（全区示范导视）'
})

const entryPreviewRoadLabel = computed(() => {
  const rawAddress = props.selectedStation?.address ? String(props.selectedStation.address).trim() : ''
  if (rawAddress) return rawAddress
  const entryLeft = String(snapshot.value.entryText || '').split('·')[0]?.trim()
  return entryLeft && entryLeft !== '道路未知' ? entryLeft : '文峰中路 / 建安大道辅路南侧'
})

function openEntryPreview() {
  entryPreviewOpen.value = true
}

function closeEntryPreview() {
  entryPreviewOpen.value = false
}

function handleGlobalKeydown(event) {
  if (event.key === 'Escape' && entryPreviewOpen.value) {
    closeEntryPreview()
  }
}

watch(entryPreviewOpen, isOpen => {
  if (typeof window === 'undefined') return
  if (isOpen) {
    window.addEventListener('keydown', handleGlobalKeydown)
  } else {
    window.removeEventListener('keydown', handleGlobalKeydown)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleGlobalKeydown)
  }
})

function getHourSlotTitle(hour, openState) {
  const clock = `${String(hour).padStart(2, '0')}:00`
  if (openState === true) return `${clock} · 营业时段（点击切换时刻）`
  if (openState === false) return `${clock} · 非营业/闭站（点击切换时刻）`
  return `${clock} · 营业状态未知（点击切换时刻）`
}

function getGunSlotTitle(typeLabel, row, slot) {
  if (slot.state === 'empty') return `${typeLabel}：无此类型充电枪配置`
  if (slot.state === 'closed') return `${typeLabel}：当前闭站暂停充电`
  const stateLabel = slot.state === 'charging' ? '充电占用中（情景估算）' : '空闲可用（情景估算）'
  return `${typeLabel}（${row.specLabel}）：估算在充 ${row.chargingGuns} 枪 / 空闲 ${row.idleGuns} 枪 · 当前格：${stateLabel}`
}
</script>

<template>
  <section
    ref="cardRef"
    class="live-status-card"
    :class="{ 'is-resizing': isResizing }"
    :style="resizableStyle"
    aria-label="服务监控实时实况"
  >
    <header class="card-head">
      <h2 class="card-title" :title="snapshot.subtitle">
        {{ snapshot.title }}
      </h2>

      <div class="head-actions">
        <span class="status-badge" :class="`is-${snapshot.badge.tone}`">
          {{ snapshot.badge.label }}
        </span>
        <button
          v-if="snapshot.scope === 'station'"
          type="button"
          class="scope-close-btn"
          title="关闭单站实况，切回魏都全区汇总"
          aria-label="切回全区实况"
          @click="emit('clear-station')"
        >
          ×
        </button>
      </div>
    </header>

    <div class="card-body">
      <!-- 枪位状态与车辆充电情况 -->
      <div class="gun-section">
        <div class="gun-head">
          <div class="gun-head-left">
            <span class="gun-section-title">枪位状态</span>
            <span class="charging-vehicle-summary" :title="snapshot.note">
              {{ snapshot.chargingSummary.headlineText }}
            </span>
          </div>
          <span class="stream-badge" :title="snapshot.note">
            {{ snapshot.chargingSummary.streamTag }}
          </span>
        </div>

        <!-- 快充 DC 6 槽 -->
        <div class="gun-row">
          <span class="gun-type-pill is-dc">快充 DC</span>
          <div class="gun-slots is-dc" role="group" :aria-label="`快充 DC 枪位状态：${snapshot.dcRow.specLabel}`">
            <span
              v-for="slot in snapshot.dcRow.slots"
              :key="`dc-${slot.index}`"
              class="gun-slot is-dc"
              :class="`is-${slot.state}`"
              :title="getGunSlotTitle('快充 DC', snapshot.dcRow, slot)"
            >
              <svg viewBox="0 0 14 14" width="11" height="11" aria-hidden="true">
                <path
                  d="M7.9 1.6 3.5 7.6h3.1l-.7 4.8 4.6-6.2H7.3l.6-4.6Z"
                  fill="currentColor"
                />
              </svg>
            </span>
          </div>
          <strong class="gun-spec is-dc" :title="`快充在充 ${snapshot.dcRow.chargingGuns} 枪 / 共 ${snapshot.dcRow.gunCount} 枪`">
            {{ snapshot.dcRow.specLabel }}
          </strong>
        </div>

        <!-- 慢充 AC 4 槽 -->
        <div class="gun-row">
          <span class="gun-type-pill is-ac">慢充 AC</span>
          <div class="gun-slots is-ac" role="group" :aria-label="`慢充 AC 枪位状态：${snapshot.acRow.specLabel}`">
            <span
              v-for="slot in snapshot.acRow.slots"
              :key="`ac-${slot.index}`"
              class="gun-slot is-ac"
              :class="`is-${slot.state}`"
              :title="getGunSlotTitle('慢充 AC', snapshot.acRow, slot)"
            >
              <svg viewBox="0 0 14 14" width="11" height="11" fill="none" aria-hidden="true">
                <circle cx="7" cy="7" r="4.6" stroke="currentColor" stroke-width="1.5" />
                <circle cx="7" cy="7" r="1.7" fill="currentColor" />
              </svg>
            </span>
          </div>
          <strong class="gun-spec is-ac" :title="`慢充在充 ${snapshot.acRow.chargingGuns} 枪 / 共 ${snapshot.acRow.gunCount} 枪`">
            {{ snapshot.acRow.specLabel }}
          </strong>
        </div>
      </div>

      <!-- 单行 24 小时开闭方格条 -->
      <div class="hours-inline-row" :title="`营业时段：${snapshot.openingHoursLabel}`">
        <span class="hours-inline-label">开闭</span>
        <div class="hours-strip" role="group" aria-label="24 小时开闭时段分布">
          <button
            v-for="(openState, hour) in snapshot.openingMask.hours"
            :key="hour"
            type="button"
            class="hour-cell"
            :class="{
              'is-open': openState === true,
              'is-closed': openState === false,
              'is-unknown': openState === null,
              'is-active': hour === snapshot.activeHour,
            }"
            :aria-pressed="hour === snapshot.activeHour"
            :title="getHourSlotTitle(hour, openState)"
            @click="emit('change-hour', hour)"
          ></button>
        </div>
        <span class="hours-inline-clock">{{ snapshot.currentLabel }}</span>
      </div>

      <!-- 底部入口道路、分时电价与「点击查看入口」按钮 -->
      <div class="entry-row" :title="snapshot.entryText">
        <span class="entry-summary">
          <span class="entry-prefix">入口：</span>
          <span class="entry-value">{{ snapshot.entryText }}</span>
        </span>
        <button
          type="button"
          class="entry-preview-btn"
          title="查看充电站入口位置导视与现场占位图"
          @click="openEntryPreview"
        >
          <svg
            class="entry-btn-icon"
            viewBox="0 0 14 14"
            width="11"
            height="11"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M7 12.2S11.2 8.7 11.2 5.6a4.2 4.2 0 1 0-8.4 0c0 3.1 4.2 6.6 4.2 6.6Z" />
            <circle cx="7" cy="5.5" r="1.4" />
          </svg>
          <span>点击查看入口</span>
        </button>
      </div>
    </div>

    <div
      class="card-resize-handle"
      role="separator"
      aria-label="拖拽调节实况卡片大小"
      title="拖拽调节卡片宽高（双击恢复默认）"
      @pointerdown="startResize"
      @dblclick="resetSize(), emit('resize-width', null)"
    >
      <svg viewBox="0 0 12 12" class="resize-icon" aria-hidden="true">
        <path d="M10.5 2.5 2.5 10.5M10.5 6.5 6.5 10.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
      </svg>
    </div>

    <!-- 站点入口位置清晰导视占位图弹窗（Teleport 到 body，避免被卡片 overflow:hidden 裁切） -->
    <Teleport to="body">
      <div
        v-if="entryPreviewOpen"
        class="entry-modal-backdrop"
        role="dialog"
        aria-modal="true"
        :aria-label="`${entryPreviewStationName} 入口位置导视图`"
        @click.self="closeEntryPreview"
      >
        <div class="entry-modal-card">
          <header class="entry-modal-head">
            <div class="entry-modal-title-group">
              <div class="entry-modal-title-row">
                <span class="entry-modal-dot" aria-hidden="true"></span>
                <h3 class="entry-modal-title">{{ entryPreviewStationName }}</h3>
                <span class="entry-modal-tag">入口位置导视（占位图）</span>
              </div>
              <p class="entry-modal-subtitle">
                入口道路：{{ entryPreviewRoadLabel }} · 营业时间：{{ snapshot.openingHoursLabel }}
              </p>
            </div>

            <button
              type="button"
              class="entry-modal-close"
              aria-label="关闭入口位置弹窗"
              title="关闭 (Esc)"
              @click="closeEntryPreview"
            >
              ×
            </button>
          </header>

          <!-- 入口清晰位置平面+街景导视占位图 -->
          <div class="entry-image-stage">
            <svg
              class="entry-diagram-svg"
              viewBox="0 0 600 320"
              role="img"
              :aria-label="`${entryPreviewStationName} 入口与进站动线示意图`"
            >
              <!-- 背景画布与场地网格 -->
              <rect x="0" y="0" width="600" height="320" fill="#f1f5f9" />
              <rect x="16" y="16" width="568" height="202" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.2" />

              <!-- 站内停车区地面纹理与分区 -->
              <rect x="32" y="30" width="320" height="84" rx="6" fill="#f0fdfa" stroke="#99f6e4" stroke-width="1.2" />
              <text x="44" y="49" fill="#0f766e" font-size="11.5" font-weight="600">
                快充 DC 车位区（{{ snapshot.dcRow.specLabel }}）
              </text>

              <!-- 6 个快充车位格 -->
              <g transform="translate(44, 58)">
                <g v-for="idx in 6" :key="`bay-dc-${idx}`" :transform="`translate(${(idx - 1) * 48}, 0)`">
                  <rect x="0" y="0" width="40" height="44" rx="4" fill="#ffffff" stroke="#0d9488" stroke-width="1.2" />
                  <rect x="12" y="4" width="16" height="6" rx="2" fill="#0f766e" />
                  <text x="20" y="29" text-anchor="middle" fill="#0f766e" font-size="10" font-family="monospace" font-weight="600">
                    DC{{ idx }}
                  </text>
                </g>
              </g>

              <!-- 慢充 AC 车位区 -->
              <rect x="368" y="30" width="198" height="84" rx="6" fill="#fffbeb" stroke="#fde68a" stroke-width="1.2" />
              <text x="380" y="49" fill="#b45309" font-size="11.5" font-weight="600">
                慢充 AC 车位区（{{ snapshot.acRow.specLabel }}）
              </text>
              <g transform="translate(380, 58)">
                <g v-for="idx in 4" :key="`bay-ac-${idx}`" :transform="`translate(${(idx - 1) * 44}, 0)`">
                  <rect x="0" y="0" width="36" height="44" rx="4" fill="#ffffff" stroke="#d97706" stroke-width="1.2" />
                  <rect x="10" y="4" width="16" height="6" rx="2" fill="#d97706" />
                  <text x="18" y="29" text-anchor="middle" fill="#b45309" font-size="10" font-family="monospace" font-weight="600">
                    AC{{ idx }}
                  </text>
                </g>
              </g>

              <!-- 站内行车通道 -->
              <rect x="32" y="128" width="534" height="44" rx="6" fill="#f8fafc" stroke="#e2e8f0" stroke-dasharray="4 3" />
              <text x="386" y="154" fill="#64748b" font-size="11" font-weight="500">
                站内单向引导通道（限速 5 km/h）
              </text>

              <!-- 围墙与主出入口道闸缺口 -->
              <line x1="16" y1="218" x2="196" y2="218" stroke="#475569" stroke-width="4" stroke-linecap="round" />
              <line x1="392" y1="218" x2="584" y2="218" stroke="#475569" stroke-width="4" stroke-linecap="round" />

              <!-- 底部市政主干道 -->
              <rect x="0" y="238" width="600" height="68" fill="#334155" />
              <line x1="16" y1="272" x2="584" y2="272" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="12 10" />
              <text x="24" y="259" fill="#e2e8f0" font-size="11.5" font-weight="600">
                {{ entryPreviewRoadLabel }}（主干道辅路 → 右转进站）
              </text>
              <text x="24" y="292" fill="#94a3b8" font-size="11">
                来车方向 ──► 距路口约 45m
              </text>

              <!-- 进站引导轨迹线（避开所有文字，从下方车道右转穿过入口道闸进入充电区） -->
              <path
                d="M 196 287 L 264 287 Q 294 287 294 252 L 294 150 L 188 150"
                fill="none"
                stroke="#0d9488"
                stroke-width="3"
                stroke-dasharray="6 4"
                stroke-linecap="round"
              />
              <polygon points="182,150 192,144 192,156" fill="#0d9488" />

              <!-- 醒目「主入口位置」高亮标注框与道闸门柱 -->
              <rect x="200" y="198" width="188" height="38" rx="8" fill="#fff7ed" stroke="#ea580c" stroke-width="1.8" />
              <circle cx="216" cy="217" r="4.5" fill="#ea580c" />
              <text x="228" y="213" fill="#9a3412" font-size="11.5" font-weight="600">
                充电站主入口
              </text>
              <text x="228" y="228" fill="#c2410c" font-size="10">
                24h 自动道闸 · 限高 2.4m
              </text>

              <!-- 入口上方悬浮定位气泡 -->
              <g transform="translate(230, 164)">
                <rect x="0" y="0" width="128" height="24" rx="12" fill="#ea580c" />
                <text x="64" y="16" text-anchor="middle" fill="#ffffff" font-size="11" font-weight="600">
                  ▼ 车辆清晰入口位置
                </text>
              </g>

              <!-- 右上角指北针 -->
              <g transform="translate(546, 182)">
                <circle cx="14" cy="14" r="13" fill="#ffffff" stroke="#cbd5e1" />
                <text x="14" y="18" text-anchor="middle" fill="#0f172a" font-size="10" font-weight="600">
                  N↑
                </text>
              </g>
            </svg>

            <span class="entry-placeholder-watermark">
              占位示意图 · 后续可替换为站点街景实拍图
            </span>
          </div>

          <!-- 底部入口导视关键要素 -->
          <footer class="entry-modal-footer">
            <div class="entry-meta-item">
              <span class="entry-meta-label">入口朝向与道路</span>
              <strong class="entry-meta-val">{{ entryPreviewRoadLabel }}（地面道闸主入口）</strong>
            </div>
            <div class="entry-meta-item">
              <span class="entry-meta-label">营业与当前电价</span>
              <strong class="entry-meta-val">{{ snapshot.openingHoursLabel }} · {{ snapshot.entryText }}</strong>
            </div>
            <div class="entry-meta-item">
              <span class="entry-meta-label">站内枪位分布</span>
              <strong class="entry-meta-val">快充 {{ snapshot.dcRow.specLabel }} / 慢充 {{ snapshot.acRow.specLabel }}</strong>
            </div>
          </footer>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.live-status-card {
  --card-scale: 1;
  position: relative;
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-card, 12px);
  background: var(--surface-card, #ffffff);
  box-shadow: var(--shadow-card, 0 1px 2px rgba(15, 23, 42, 0.04));
  overflow: hidden;
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  transition: border-color 0.16s var(--ease-out, ease), box-shadow 0.16s var(--ease-out, ease);
}

.live-status-card.is-resizing {
  user-select: none;
  border-color: var(--accent, #0f766e);
  box-shadow: 0 8px 24px rgba(15, 118, 110, 0.12);
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: calc(8px * var(--card-scale)) calc(12px * var(--card-scale));
  background: var(--surface-card, #ffffff);
  border-bottom: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  flex-shrink: 0;
}

.card-title {
  margin: 0;
  font-size: calc(13.5px * var(--card-scale));
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.head-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: calc(20px * var(--card-scale));
  padding: 0 calc(8px * var(--card-scale));
  border-radius: var(--radius-tag, 6px);
  border: 1px solid transparent;
  font-size: calc(11px * var(--card-scale));
  font-weight: 600;
  white-space: nowrap;
}

.status-badge::before {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

.status-badge.is-caution {
  background: #fffbeb;
  border-color: rgba(217, 119, 6, 0.24);
  color: #b45309;
}

.status-badge.is-exceed {
  background: #fef2f2;
  border-color: rgba(220, 38, 38, 0.24);
  color: #b91c1c;
}

.status-badge.is-normal {
  background: #f0fdfa;
  border-color: rgba(15, 118, 110, 0.22);
  color: #0f766e;
}

.status-badge.is-closed {
  background: var(--surface-raised, #f1f5f9);
  border-color: var(--border-hairline, rgba(15, 23, 42, 0.08));
  color: var(--text-secondary, #4b5565);
}

.scope-close-btn {
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted, #6b7487);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.15s var(--ease-out, ease), color 0.15s var(--ease-out, ease);
}

.scope-close-btn:hover {
  background: var(--surface-raised, #f1f5f9);
  color: var(--text-primary, #111827);
}

.card-body {
  flex: 1;
  min-height: 0;
  padding: calc(8px * var(--card-scale)) calc(12px * var(--card-scale)) calc(8px * var(--card-scale));
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: calc(6px * var(--card-scale));
}

.gun-section {
  display: flex;
  flex-direction: column;
  gap: calc(4px * var(--card-scale));
}

.gun-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.gun-head-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.gun-section-title {
  font-size: calc(11.5px * var(--card-scale));
  font-weight: 600;
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
}

.charging-vehicle-summary {
  font-size: calc(11px * var(--card-scale));
  font-weight: 600;
  color: var(--accent, #0f766e);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

/* 去掉胶囊边框，作为安静的等宽元信息提示 */
.stream-badge {
  font-size: calc(10.5px * var(--card-scale));
  font-weight: 500;
  font-family: var(--font-mono);
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
  flex-shrink: 0;
}

.gun-row {
  display: grid;
  grid-template-columns: calc(56px * var(--card-scale)) minmax(0, 1fr) auto;
  align-items: center;
  gap: calc(8px * var(--card-scale));
}

.gun-type-pill {
  height: calc(20px * var(--card-scale));
  border-radius: 4px;
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  background: var(--surface-subtle, #f8fafc);
  font-size: calc(10.5px * var(--card-scale));
  font-weight: 600;
  font-family: var(--font-mono);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
}

.gun-type-pill.is-dc {
  color: var(--text-primary, #111827);
}

.gun-type-pill.is-ac {
  color: var(--accent, #0f766e);
}

.gun-slots {
  display: flex;
  align-items: center;
  gap: calc(4px * var(--card-scale));
  min-width: 0;
}

.gun-slot {
  width: calc(20px * var(--card-scale));
  height: calc(20px * var(--card-scale));
  border-radius: 4px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  background: var(--surface-subtle, #f8fafc);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition:
    background-color 0.16s var(--ease-out, ease),
    border-color 0.16s var(--ease-out, ease);
}

.gun-slot.is-dc.is-charging {
  background: #fff7ed;
  border-color: #d97706;
  color: #d97706;
}

.gun-slot.is-dc.is-idle {
  background: var(--surface-subtle, #f8fafc);
  border-color: rgba(15, 23, 42, 0.12);
  color: #94a3b8;
}

.gun-slot.is-ac.is-charging {
  background: #f0fdfa;
  border-color: #0d9488;
  color: #0f766e;
}

.gun-slot.is-ac.is-idle {
  background: var(--surface-subtle, #f8fafc);
  border-color: rgba(15, 23, 42, 0.12);
  color: #94a3b8;
}

.gun-slot.is-empty,
.gun-slot.is-closed {
  background: var(--surface-subtle, #f8fafc);
  border: 1px dashed rgba(15, 23, 42, 0.14);
  color: #cbd5e1;
}

.gun-spec {
  font-size: calc(11px * var(--card-scale));
  font-weight: 600;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.gun-spec.is-dc {
  color: var(--text-primary, #111827);
}

.gun-spec.is-ac {
  color: var(--accent, #0f766e);
}

.hours-inline-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
}

.hours-inline-label {
  font-size: calc(11px * var(--card-scale));
  font-weight: 500;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
}

.hours-strip {
  display: grid;
  grid-template-columns: repeat(24, minmax(0, 1fr));
  gap: 2px;
  align-items: center;
}

.hour-cell {
  height: calc(8px * var(--card-scale));
  padding: 0;
  border: none;
  border-radius: 2px;
  cursor: pointer;
  transition: transform 0.12s var(--ease-out, ease), background-color 0.12s var(--ease-out, ease);
}

.hour-cell:hover {
  transform: scaleY(1.25);
}

.hour-cell.is-open {
  background: var(--accent, #0f766e);
}

.hour-cell.is-closed {
  background: #dce3ec;
}

.hour-cell.is-unknown {
  background: #e2e8f0;
}

.hour-cell.is-active {
  background: var(--status-warn, #d97706);
  box-shadow: 0 0 0 1px #ffffff, 0 0 0 2px var(--status-warn, #d97706);
  position: relative;
  z-index: 2;
}

.hours-inline-clock {
  font-size: calc(10.5px * var(--card-scale));
  font-family: var(--font-mono);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
}

.entry-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: calc(11px * var(--card-scale));
  color: var(--text-secondary, #4b5565);
  min-width: 0;
}

.entry-summary {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  flex: 1 1 auto;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.entry-prefix {
  color: var(--text-muted, #6b7487);
  flex-shrink: 0;
}

.entry-value {
  font-weight: 500;
  color: var(--text-primary, #111827);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 「点击查看入口」仪器感触发按钮 */
.entry-preview-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: calc(22px * var(--card-scale));
  padding: 0 calc(8px * var(--card-scale));
  border-radius: var(--radius-tag, 6px);
  border: 1px solid rgba(15, 118, 110, 0.26);
  background: rgba(15, 118, 110, 0.06);
  color: var(--accent, #0f766e);
  font-size: calc(10.5px * var(--card-scale));
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition:
    background-color 0.15s var(--ease-out, ease),
    border-color 0.15s var(--ease-out, ease),
    color 0.15s var(--ease-out, ease);
}

.entry-preview-btn:hover {
  background: rgba(15, 118, 110, 0.12);
  border-color: var(--accent, #0f766e);
  color: #0d5e57;
}

.entry-preview-btn:focus-visible {
  outline: 2px solid var(--accent, #0f766e);
  outline-offset: 2px;
}

.entry-btn-icon {
  flex-shrink: 0;
}

/* 站点入口位置导视占位图弹窗（Teleport 到 body） */
.entry-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(15, 23, 42, 0.42);
  backdrop-filter: blur(3px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.entry-modal-card {
  width: min(640px, 92vw);
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: #ffffff;
  box-shadow: 0 20px 48px rgba(15, 23, 42, 0.2), 0 4px 12px rgba(15, 23, 42, 0.08);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.entry-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px 12px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.08);
}

.entry-modal-title-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.entry-modal-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.entry-modal-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #0f766e;
  flex-shrink: 0;
}

.entry-modal-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: #111827;
}

.entry-modal-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #f8fafc;
  font-size: 11px;
  font-weight: 500;
  font-family: var(--font-mono);
  color: #6b7487;
}

.entry-modal-subtitle {
  margin: 0;
  font-size: 12px;
  color: #4b5565;
}

.entry-modal-close {
  width: 28px;
  height: 28px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 6px;
  background: #f8fafc;
  color: #4b5565;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.entry-modal-close:hover {
  background: #f1f5f9;
  color: #111827;
}

.entry-image-stage {
  position: relative;
  padding: 12px 16px;
  background: #f8fafc;
}

.entry-diagram-svg {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.1);
}

.entry-placeholder-watermark {
  position: absolute;
  right: 26px;
  bottom: 20px;
  padding: 3px 8px;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.72);
  color: #f8fafc;
  font-size: 10.5px;
  font-family: var(--font-mono);
  pointer-events: none;
}

.entry-modal-footer {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  padding: 12px 16px 14px;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
  background: #ffffff;
}

.entry-meta-item {
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.entry-meta-label {
  font-size: 11px;
  color: #6b7487;
}

.entry-meta-val {
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.35;
  color: #111827;
  word-break: break-word;
}

.card-resize-handle {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 15px;
  height: 15px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #94a3b8;
  cursor: nwse-resize;
  border-radius: 4px;
  opacity: 0.65;
  transition:
    opacity 0.15s var(--ease-out, ease),
    color 0.15s var(--ease-out, ease),
    background-color 0.15s var(--ease-out, ease);
}

.card-resize-handle:hover {
  opacity: 1;
  color: var(--accent, #0f766e);
  background: var(--accent-soft, rgba(15, 118, 110, 0.08));
}

.resize-icon {
  width: 11px;
  height: 11px;
}

@media (max-height: 940px) {
  .card-head {
    padding: calc(7px * var(--card-scale)) calc(12px * var(--card-scale));
  }

  .card-body {
    padding: calc(7px * var(--card-scale)) calc(12px * var(--card-scale)) calc(7px * var(--card-scale));
    gap: calc(5px * var(--card-scale));
  }

  .gun-section {
    gap: calc(4px * var(--card-scale));
  }

  .gun-slot {
    width: calc(19px * var(--card-scale));
    height: calc(19px * var(--card-scale));
  }
}

@media (max-height: 830px) {
  .card-head {
    padding: calc(6px * var(--card-scale)) calc(10px * var(--card-scale));
  }

  .card-title {
    font-size: calc(13px * var(--card-scale));
  }

  .card-body {
    padding: calc(6px * var(--card-scale)) calc(10px * var(--card-scale)) calc(6px * var(--card-scale));
    gap: calc(4px * var(--card-scale));
  }

  .gun-type-pill {
    height: calc(18px * var(--card-scale));
    font-size: calc(10px * var(--card-scale));
  }

  .gun-slot {
    width: calc(18px * var(--card-scale));
    height: calc(18px * var(--card-scale));
  }

  .hour-cell {
    height: calc(7px * var(--card-scale));
  }

  .entry-row {
    font-size: calc(10.5px * var(--card-scale));
  }
}
</style>
