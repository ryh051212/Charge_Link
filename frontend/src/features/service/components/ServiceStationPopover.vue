<script setup>
// 服务监控地图右侧按需弹出的「站点条件」浮窗（纯展示组件）：
// 展示选中站点的真实 S04 属性（交直流枪数、装机功率、营业时间、当前时段电价与可用率），缺失值显示「未知」。

const PERIOD_LABELS = {
  early_morning: '凌晨',
  morning: '上午',
  afternoon: '下午',
  night: '夜间',
}

const props = defineProps({
  station: {
    type: Object,
    required: true,
  },
  timePeriod: {
    type: String,
    default: 'morning',
  },
})

const emit = defineEmits(['close', 'focus-station'])

function formatNullableMetric(value, suffix = '') {
  if (value === null || value === undefined) return '未知'
  return `${value}${suffix}`
}
</script>

<template>
  <aside class="station-detail-card" aria-label="站点条件详情">
    <header class="detail-head">
      <div class="detail-title-group">
        <h3 class="detail-title">{{ props.station.name }}</h3>
        <span
          class="detail-status-badge"
          :style="{
            backgroundColor: props.station.statusBadgeBg,
            borderColor: props.station.statusBadgeBorder,
            color: props.station.statusBadgeText,
          }"
        >
          {{ props.station.statusLabel }}
        </span>
      </div>
      <button
        type="button"
        class="detail-close-btn"
        aria-label="关闭站点详情"
        @click="emit('close')"
      >
        ×
      </button>
    </header>

    <p v-if="props.station.address" class="detail-address">
      {{ props.station.address }}
    </p>

    <div class="detail-grid">
      <div class="detail-cell">
        <span class="cell-label">交直流枪数</span>
        <strong class="cell-value">
          快 {{ formatNullableMetric(props.station.dcGuns) }} · 慢 {{ formatNullableMetric(props.station.acGuns) }}
        </strong>
      </div>
      <div class="detail-cell">
        <span class="cell-label">装机功率</span>
        <strong class="cell-value">
          {{ formatNullableMetric(props.station.installedPowerKw, ' kW') }}
        </strong>
      </div>
      <div class="detail-cell">
        <span class="cell-label">营业时间</span>
        <strong class="cell-value">
          {{ props.station.openingHours || '未知' }}
        </strong>
      </div>
      <div class="detail-cell">
        <span class="cell-label">{{ PERIOD_LABELS[props.timePeriod] || '当前' }}电价</span>
        <strong class="cell-value">
          {{ props.station.currentPeriodPrice != null ? `${props.station.currentPeriodPrice.toFixed(2)} 元/度` : '未知' }}
        </strong>
      </div>
    </div>

    <div class="detail-meta-row">
      <span>可用率：{{ props.station.availabilityRate != null ? `${(props.station.availabilityRate * 100).toFixed(1)}%` : '未知' }}</span>
      <span>{{ props.station.isSimulated ? '情景补全数据' : '原始观测' }}</span>
    </div>

    <div class="detail-actions">
      <button
        type="button"
        class="detail-action-btn"
        @click="emit('focus-station', props.station)"
      >
        定位
      </button>
    </div>
  </aside>
</template>

<style scoped>
.station-detail-card {
  position: absolute;
  top: 12px;
  right: 54px;
  z-index: 13;
  width: 272px;
  padding: 12px 14px;
  border: 1px solid #cbd5e1;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.14);
  backdrop-filter: blur(6px);
}

.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.detail-title-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.detail-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: #0f172a;
  line-height: 1.35;
}

.detail-status-badge {
  align-self: flex-start;
  padding: 1px 7px;
  border: 1px solid;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.detail-close-btn {
  border: none;
  background: transparent;
  font-size: 16px;
  line-height: 1;
  color: #64748b;
  cursor: pointer;
  padding: 0 2px;
}

.detail-address {
  margin: 6px 0 0;
  font-size: 11.5px;
  color: #64748b;
  line-height: 1.4;
}

.detail-grid {
  margin-top: 10px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.detail-cell {
  padding: 6px 8px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cell-label {
  font-size: 10.5px;
  color: #64748b;
}

.cell-value {
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.detail-meta-row {
  margin-top: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: #64748b;
}

.detail-actions {
  margin-top: 8px;
  display: flex;
  justify-content: flex-end;
}

.detail-action-btn {
  height: 26px;
  padding: 0 10px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #ffffff;
  font-size: 11.5px;
  font-weight: 600;
  color: #0f766e;
  cursor: pointer;
}

.detail-action-btn:hover {
  background: #f0fdfa;
  border-color: #0f766e;
}
</style>
