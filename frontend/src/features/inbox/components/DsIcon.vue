<script setup>
// 统一线性图标库：20×20 viewBox、currentColor 描边、线宽由 --ds-icon-stroke 动态控制。
// 仅做纯展示，不承载任何业务语义或事件。
const props = defineProps({
  name: {
    type: String,
    default: 'station',
  },
  size: {
    type: Number,
    default: 16,
  },
})
</script>

<template>
  <svg
    class="ds-icon"
    :width="props.size"
    :height="props.size"
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <!-- 充电站 -->
    <template v-if="props.name === 'station'">
      <path d="M5.2 17V4.6a1.6 1.6 0 0 1 1.6-1.6h5.6a1.6 1.6 0 0 1 1.6 1.6V17" />
      <path d="M3 17h14" />
      <path d="M10.5 6.2 8.1 9.8h2.4l-.5 3.4 2.4-3.7h-2.4l.5-3.3z" />
    </template>

    <!-- 闪电 -->
    <template v-else-if="props.name === 'bolt'">
      <path d="M11.2 2.4 4.6 11h4.5l-.6 6.6L15.4 9h-4.5l.3-6.6z" />
    </template>

    <!-- 充电枪 -->
    <template v-else-if="props.name === 'plug'">
      <path d="M7.2 2.8v3.6M12.8 2.8v3.6" />
      <path d="M5 6.4h10v3.1a5 5 0 0 1-10 0V6.4Z" />
      <path d="M10 14.5V17" />
    </template>

    <!-- 告警 -->
    <template v-else-if="props.name === 'alert'">
      <path d="M10 3.1 17 15.2a1 1 0 0 1-.9 1.5H3.9a1 1 0 0 1-.9-1.5L10 3.1z" />
      <path d="M10 8v3.2" />
      <path d="M10 13.8v.1" />
    </template>

    <!-- 维修 -->
    <template v-else-if="props.name === 'wrench'">
      <path d="M12.9 3.2a4 4 0 0 0-4.6 5.7L3.6 13.6a1.7 1.7 0 0 0 2.4 2.4l4.7-4.7a4 4 0 0 0 5.7-4.6l-2.5 2.5-2.1-2.1 2.5-2.5z" />
    </template>

    <!-- 时钟 -->
    <template v-else-if="props.name === 'clock'">
      <circle cx="10" cy="10" r="7" />
      <path d="M10 6v4.2l2.8 1.7" />
    </template>

    <!-- 勾选 -->
    <template v-else-if="props.name === 'check'">
      <path d="M4.2 10.4 8.2 14.4 15.8 5.8" />
    </template>

    <!-- 用户 -->
    <template v-else-if="props.name === 'user'">
      <circle cx="10" cy="6.8" r="3.2" />
      <path d="M4 16.5a6.2 6.2 0 0 1 12 0" />
    </template>

    <!-- 搜索 -->
    <template v-else-if="props.name === 'search'">
      <circle cx="8.8" cy="8.8" r="5.3" />
      <path d="m12.8 12.8 3.8 3.8" />
    </template>

    <!-- 筛选 -->
    <template v-else-if="props.name === 'filter'">
      <path d="M3 4.6h14l-5.4 6.4v4.6L8.4 17v-6L3 4.6z" />
    </template>

    <!-- 导出 -->
    <template v-else-if="props.name === 'export'">
      <path d="M10 3v9.4" />
      <path d="m6.5 6.5 3.5-3.5 3.5 3.5" />
      <path d="M3.5 12.8v2.4a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-2.4" />
    </template>

    <!-- 调节滑块 -->
    <template v-else-if="props.name === 'sliders'">
      <path d="M4 5.5h5.4M14.6 5.5H16M4 10h1.4M10.6 10H16M4 14.5h7.4M15.6 14.5H16" />
      <circle cx="12" cy="5.5" r="1.6" />
      <circle cx="8" cy="10" r="1.6" />
      <circle cx="13" cy="14.5" r="1.6" />
    </template>

    <!-- 更多（竖排三点） -->
    <template v-else-if="props.name === 'more'">
      <circle cx="10" cy="4.6" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="10" cy="10" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="10" cy="15.4" r="1.1" fill="currentColor" stroke="none" />
    </template>

    <!-- 右箭头 -->
    <template v-else-if="props.name === 'chevron-right'">
      <path d="m7.5 4.8 5.2 5.2-5.2 5.2" />
    </template>

    <!-- 地图 -->
    <template v-else-if="props.name === 'map'">
      <path d="M2.6 5 7 3.4l6 2 4.4-1.6v11L13 16.4l-6-2-4.4 1.6V5z" />
      <path d="M7 3.4v11M13 5.4v11" />
    </template>

    <!-- 立方体（3D） -->
    <template v-else-if="props.name === 'cube'">
      <path d="M10 2.4 16.8 6v8L10 17.6 3.2 14V6L10 2.4z" />
      <path d="M10 10 16.8 6M10 10v7.6M10 10 3.2 6" />
    </template>

    <!-- 网格 -->
    <template v-else-if="props.name === 'grid'">
      <rect x="3" y="3" width="5.6" height="5.6" rx="1.4" />
      <rect x="11.4" y="3" width="5.6" height="5.6" rx="1.4" />
      <rect x="3" y="11.4" width="5.6" height="5.6" rx="1.4" />
      <rect x="11.4" y="11.4" width="5.6" height="5.6" rx="1.4" />
    </template>

    <!-- 列表 -->
    <template v-else-if="props.name === 'list'">
      <circle cx="3.6" cy="5" r="1" fill="currentColor" stroke="none" />
      <circle cx="3.6" cy="10" r="1" fill="currentColor" stroke="none" />
      <circle cx="3.6" cy="15" r="1" fill="currentColor" stroke="none" />
      <path d="M7 5h9.4M7 10h9.4M7 15h9.4" />
    </template>

    <!-- 离线 -->
    <template v-else-if="props.name === 'offline'">
      <circle cx="10" cy="10" r="7" />
      <path d="M5.2 5.2l9.6 9.6" />
    </template>

    <!-- 锁桩 -->
    <template v-else-if="props.name === 'lock'">
      <rect x="4.5" y="9" width="11" height="8" rx="1.7" />
      <path d="M7 9V6.6a3 3 0 0 1 6 0V9" />
    </template>

    <!-- 车辆（占位） -->
    <template v-else-if="props.name === 'car'">
      <path d="M3.4 12.2 4.6 8.5a1.6 1.6 0 0 1 1.5-1.1h7.8a1.6 1.6 0 0 1 1.5 1.1l1.2 3.7" />
      <path d="M3.4 12.2h13.2v3a.9.9 0 0 1-.9.9h-1.1a.9.9 0 0 1-.9-.9v-.7H6.3v.7a.9.9 0 0 1-.9.9H4.3a.9.9 0 0 1-.9-.9v-3z" />
      <path d="M6 13.7h.1M13.9 13.7h.1" />
    </template>

    <!-- 发送（移动端回传） -->
    <template v-else-if="props.name === 'send'">
      <path d="M17 3.4 2.8 8.6l5.4 2.2 2.1 5.5L17 3.4z" />
      <path d="m8.2 10.8 4.4-4.4" />
    </template>
  </svg>
</template>

<style scoped>
.ds-icon {
  display: inline-block;
  flex: none;
  vertical-align: middle;
  stroke-width: var(--ds-icon-stroke, 1.65);
}
</style>
