<script setup>
// 登录页左侧俯视建筑线稿插图：同一套 24° 斜角充电站规划线稿同时支持浅色（黑白纸感）与暗色（深炭鼠尾草绿制图风）
const props = defineProps({
  dark: {
    type: Boolean,
    default: false,
  },
})
</script>

<template>
  <svg
    class="login-line-art"
    :class="{ 'is-dark': props.dark }"
    viewBox="0 0 640 720"
    preserveAspectRatio="xMidYMid slice"
    role="img"
    :aria-label="props.dark ? '暗色俯视建筑线稿，电动汽车停在充电车位，充电线连接汽车和桩体' : '黑白俯视线稿，电动汽车停在充电车位，充电线连接汽车和桩体'"
    fill="none"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <defs>
      <pattern id="login-paving-joints" width="36" height="36" patternUnits="userSpaceOnUse">
        <path d="M36 0H0V36" stroke="var(--la-paving)" />
      </pattern>
      <pattern id="login-planting-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <path d="M0 0V7" stroke="var(--la-hatch)" stroke-width="2" />
      </pattern>

      <g id="login-line-car" fill="var(--la-car-fill)" stroke="var(--la-ink-strong)" stroke-width="1.8">
        <path d="M-22-29h-5v14h5m44-14h5v14h-5m-44 29h-5v14h5m44-14h5v14h-5" fill="var(--la-wheel-fill)" stroke-width="1.3" />
        <path d="M-23-15l-6 2v5l6-1m46-6 6 2v5l-6-1" />
        <path d="M0-58c18 0 24 6 24 27v61c0 19-5 25-24 25s-24-6-24-25v-61C-24-52-18-58 0-58Z" />
        <path d="M-19-24q19-10 38 0l-4 13q-15-4-30 0Zm4 39q15 4 30 0l4 13q-19 7-38 0Z" fill="var(--la-glass-fill)" stroke-width="1.25" />
        <path d="M-18-17v38m36-38v38m-31-30v21m26-21v21M-17-41q17-7 34 0M-17 39q17 5 34 0" stroke-width="1.15" />
        <path d="m-17-49 6-1m22 0 6 1m-34 96 6 1m22 0 6-1" stroke="var(--la-lamp-stroke)" stroke-width="2.5" />
      </g>

      <g id="login-line-charger" stroke="var(--la-ink-strong)" stroke-width="1.5">
        <rect x="-14" y="-11" width="28" height="22" rx="3" fill="var(--la-charger-base)" />
        <rect x="-10" y="-15" width="20" height="23" rx="3" fill="var(--la-charger-body)" />
        <rect x="-4" y="-10" width="8" height="4" rx="1" fill="var(--la-charger-screen)" stroke="none" />
        <path d="M-4 1h8" />
      </g>

      <g id="login-line-tree" stroke="var(--la-tree-stroke)" stroke-width="1.25">
        <path d="M0-31c7-5 15-2 19 5 9-1 15 7 13 14 7 6 7 14 1 20 2 9-4 16-12 16-4 8-12 10-19 5-7 6-16 4-21-3-9 1-15-5-14-13-7-4-9-13-3-20-2-9 4-16 13-17C-17-33-7-35 0-31Z" fill="var(--la-tree-fill)" />
        <path d="M-18-12c3-6 9-8 14-7m17 6c6 2 9 6 9 11m-37 11c3 5 8 7 14 5m12 5 5-3" />
        <path d="M-5 0H5M0-5V5" stroke="var(--la-tree-center)" />
      </g>
    </defs>

    <rect width="640" height="720" fill="var(--la-bg)" />

    <!-- 统一旋转整块场地，保持车辆、车位和车道之间的角度。 -->
    <g transform="translate(318 325) rotate(-24)">
      <path d="M-550-210H197q44 0 68 36l33 48h240v72H-550Z" fill="url(#login-paving-joints)" />
      <path d="M-550-168H201q30 0 48 25l37 55h262M-550-157H198q27 0 42 23l39 56h267" stroke="var(--la-curb)" />
      <path d="M-148-148H133a26 26 0 0 1 0 52h-281a26 26 0 0 1 0-52Z" fill="url(#login-planting-hatch)" stroke="var(--la-curb)" />
      <use href="#login-line-tree" transform="translate(-147 -131) scale(.84)" />
      <use href="#login-line-tree" transform="translate(-77 -136) scale(1.05)" />
      <use href="#login-line-tree" transform="translate(72 -130) scale(.77)" />
      <use href="#login-line-tree" transform="translate(129 -131) scale(.92)" />

      <!-- 用较清晰的轮廓突出桩体、车身、充电线与空位闪电标识。 -->
      <rect x="-234" y="-94" width="448" height="33" rx="9" fill="var(--la-island-fill)" stroke="var(--la-line-mid)" stroke-width="1.3" />
      <path d="M-218-88h417" stroke="var(--la-island-hairline)" />
      <path d="M-218-61H198v163h-416Z" fill="var(--la-bay-fill)" stroke="var(--la-bay-stroke)" stroke-width="1.4" />
      <path d="M-114-61v163M-10-61v163M94-61v163" stroke="var(--la-line-mid)" stroke-width="1.4" />
      <path d="M-215 96h407" stroke="var(--la-bay-dash)" stroke-dasharray="2 5" />

      <use href="#login-line-charger" x="-166" y="-74" />
      <use href="#login-line-charger" x="-62" y="-74" />
      <use href="#login-line-charger" x="42" y="-74" />
      <use href="#login-line-charger" x="146" y="-74" />
      <path d="M-152-73c27-4 28 23 10 41m94-41c27-4 28 23 10 41m94-41c27-4 28 23 10 41" stroke="var(--la-cable)" stroke-width="2.1" />
      <use href="#login-line-car" x="-166" y="23" />
      <use href="#login-line-car" x="-62" y="21" />
      <use href="#login-line-car" x="42" y="24" />
      <path d="m151 0-19 27h14l-3 17 19-27h-14Z" fill="var(--la-bolt-fill)" stroke="var(--la-bolt-stroke)" stroke-width="1.6" />

      <path d="M-560 113h1120v134H-560Z" fill="var(--la-road-fill)" />
      <path d="M-560 113h1120m-1120 134h1120" stroke="var(--la-line-mid)" stroke-width="1.4" />
      <path d="M-560 180h1120" stroke="var(--la-road-center)" stroke-width="1.55" stroke-dasharray="21 17" />
      <path d="M-189 221h38m-9-7 9 7-9 7m257-86H59m9-7-9 7 9 7" stroke="var(--la-road-arrow)" stroke-width="1.55" />
      <path d="M-260 123h21m-21 11h21m-21 11h21m-21 11h21m-21 11h21m-21 11h21m-21 11h21m-21 11h21m-21 11h21m-21 11h21m-21 11h21" stroke="var(--la-crosswalk)" stroke-width="4" />
      <use href="#login-line-car" transform="translate(74 215) rotate(90) scale(.84)" />
      <path d="M-550 257h1100m-1100 17h1100" stroke="var(--la-line-soft)" />
      <path d="M-176 274H-24v85h-152Zm321 0h148v85H145Z" fill="url(#login-planting-hatch)" stroke="var(--la-line-soft)" />
      <use href="#login-line-tree" transform="translate(-144 306) scale(.77)" />
      <use href="#login-line-tree" transform="translate(181 302) scale(.77)" />
    </g>
  </svg>
</template>

<style scoped>
.login-line-art {
  --la-bg: #f5f5f4;
  --la-paving: #dbdbdb;
  --la-hatch: #d4d4d4;
  --la-curb: #8e8e8e;
  --la-line-mid: #737373;
  --la-line-soft: #b2b2b2;
  --la-island-fill: #ffffff;
  --la-island-hairline: #c9c9c9;
  --la-bay-fill: #ededec;
  --la-bay-stroke: #626262;
  --la-bay-dash: #aaaaaa;
  --la-road-fill: #eeeeee;
  --la-road-center: #8f8f8f;
  --la-road-arrow: #777777;
  --la-crosswalk: #aaaaaa;
  --la-tree-fill: #f7f7f6;
  --la-tree-stroke: #777777;
  --la-tree-center: #444444;
  --la-ink-strong: #171717;
  --la-car-fill: #ffffff;
  --la-wheel-fill: #383838;
  --la-glass-fill: #dedede;
  --la-lamp-stroke: #171717;
  --la-charger-base: #eeeeee;
  --la-charger-body: #ffffff;
  --la-charger-screen: #454545;
  --la-cable: #202020;
  --la-bolt-fill: none;
  --la-bolt-stroke: #4a4a4a;
}

/* 暗色模式：深炭橄榄黑制图底色 + 银灰建筑线稿 + 鼠尾草暖绿能量点缀（与 LoginView.is-dark 色系完全同源） */
.login-line-art.is-dark {
  --la-bg: #141715;
  --la-paving: #202521;
  --la-hatch: #262d27;
  --la-curb: #444e46;
  --la-line-mid: #4e5950;
  --la-line-soft: #333b35;
  --la-island-fill: #1b201c;
  --la-island-hairline: #2d352f;
  --la-bay-fill: #191e1a;
  --la-bay-stroke: #566258;
  --la-bay-dash: #465048;
  --la-road-fill: #171b18;
  --la-road-center: #59655b;
  --la-road-arrow: #6b786d;
  --la-crosswalk: #3e4740;
  --la-tree-fill: #171b18;
  --la-tree-stroke: #5b675d;
  --la-tree-center: #7e8d80;
  --la-ink-strong: #dce3dc;
  --la-car-fill: #1f2521;
  --la-wheel-fill: #0d100e;
  --la-glass-fill: #313a33;
  --la-lamp-stroke: #e9efe9;
  --la-charger-base: #232a25;
  --la-charger-body: #181d19;
  --la-charger-screen: #b2c49c;
  --la-cable: #b2c49c;
  --la-bolt-fill: rgba(178, 196, 156, 0.16);
  --la-bolt-stroke: #b2c49c;
}
</style>
