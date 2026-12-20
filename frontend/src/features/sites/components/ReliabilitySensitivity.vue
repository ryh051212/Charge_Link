<script setup>
import { computed, inject } from 'vue'
import { compareReliability } from '../models/reliabilitySensitivity.js'

const reliability = inject('stationReliability')
const result = computed(() => compareReliability(
  reliability.stations.value, reliability.reports.value, reliability.now.value,
))
</script>

<template>
  <div class="reliability-view">
    <p v-if="reliability.status.value === 'error'" role="alert">故障历史读取失败，未进行排名比较。</p>
    <p v-else-if="reliability.status.value !== 'ready' || !result.total" role="status">正在读取站点与故障历史…</p>
    <template v-else>
      <p><b>设备可靠度 · {{ result.total }} 站</b>　{{ result.sampled }} 站有样本 · 基准为先验 80、平滑项 4、半衰期 30 天</p>
      <p v-if="!result.sampled">当前全站按先验并列，缺少故障样本，暂不能标定参数。</p>
      <table>
        <thead><tr><th>单项调整</th><th>均分变化</th><th>名次变化站数</th><th>最大变动</th><th>站点与名次示例</th></tr></thead>
        <tbody>
          <tr v-for="row in result.rows" :key="row.label">
            <th>{{ row.label }}</th><td>{{ row.meanDelta.toFixed(2) }}</td><td>{{ row.changed }}</td>
            <td>{{ row.maxShift }} 位</td><td>{{ row.example || '—' }}</td>
          </tr>
        </tbody>
      </table>
    </template>
  </div>
</template>

<style scoped>
.reliability-view { overflow:auto; min-height:0; padding:4px 10px; font-size:12px; font-variant-numeric:tabular-nums }
p { margin:0 0 6px }
table { width:100%; border-collapse:collapse; text-align:right }
td,th { padding:5px 8px; border-bottom:1px solid #94a3b833; white-space:nowrap }
th:first-child, :is(td,th):last-child { text-align:left }
thead { background:#94a3b81a }
</style>
