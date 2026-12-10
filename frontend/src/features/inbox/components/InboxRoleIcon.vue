<script setup>
// v13 角色专属几何图标：全部（四点汇聚）、车主（电动轿跑）、运维（工程扳手）、勘察（定位准星罗盘）
defineProps({
  role: {
    type: String,
    default: 'all',
  },
  size: {
    type: Number,
    default: 13,
  },
})
</script>

<template>
  <span class="ib-ico" aria-hidden="true">
    <svg
      v-if="role === 'owner'"
      :width="size"
      :height="size"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      stroke-width="1.55"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M2.4 7.3 3.4 4.3A1.3 1.3 0 0 1 4.6 3.4h4.8a1.3 1.3 0 0 1 1.2.9l1 3" />
      <rect x="1.8" y="7" width="10.4" height="3.5" rx="1.2" />
      <path d="M3.4 10.5v1.3M10.6 10.5v1.3" />
      <circle cx="4.3" cy="8.8" r="0.65" fill="currentColor" stroke="none" />
      <circle cx="9.7" cy="8.8" r="0.65" fill="currentColor" stroke="none" />
    </svg>
    <svg
      v-else-if="role === 'ops'"
      :width="size"
      :height="size"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      stroke-width="1.55"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M9.7 2.1a2.7 2.7 0 0 0-3.2 3.3L2.5 9.4a1.35 1.35 0 0 0 1.9 1.9l4-4a2.7 2.7 0 0 0 3.3-3.2l-1.5 1.5-1.4-.4-.4-1.4 1.3-1.7z" />
    </svg>
    <svg
      v-else-if="role === 'survey'"
      :width="size"
      :height="size"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      stroke-width="1.55"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <circle cx="7" cy="7" r="4.5" />
      <path d="M7 1.3v1.6M7 11.1v1.6M1.3 7h1.6M11.1 7h1.6" />
      <polygon points="5.6,8.4 6.4,5.8 8.4,5.6 7.6,8.2" fill="currentColor" stroke="none" />
    </svg>
    <svg
      v-else
      :width="size"
      :height="size"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      stroke-width="1.65"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <circle cx="4.3" cy="4.3" r="1.55" />
      <circle cx="9.7" cy="4.3" r="1.55" />
      <circle cx="4.3" cy="9.7" r="1.55" />
      <circle cx="9.7" cy="9.7" r="1.55" />
    </svg>
  </span>
</template>
