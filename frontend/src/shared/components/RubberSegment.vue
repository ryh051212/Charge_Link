<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  DEADZONE, DILATE, FLICK, HANDOFF, SLOP, SPRING_MOMENTUM, SPRING_RELAX, SPRING_UI,
  clamp, computeDilateTargets, cubicBezierEaseOut, cubicBezierSlope,
  nearestSlot, project, rubber, stepSpring, velocityOf,
} from './rubberSegmentPhysics.js'

const props = defineProps({
  items: { type: Array, required: true },
  modelValue: [String, Number],
  role: { type: String, default: 'radiogroup' },
  disabled: Boolean,
  equalSlots: Boolean,
  draggable: { type: Boolean, default: true },
  stretch: { type: Number, default: 100 },
  squash: { type: Number, default: 3 },
  glide: { type: Number, default: 75 },
  speed: { type: Number, default: 1 },
  trackColor: String,
  thumbColor: String,
  textColor: String,
  activeTextColor: String,
})
const emit = defineEmits(['update:modelValue'])
const rail = ref(null)
const pressed = ref(-1)
const held = ref(false)
const tabs = computed(() => props.role === 'tablist')
const selected = computed(() => props.items.findIndex(item => item.value === props.modelValue))
const disabledMask = computed(() => props.items.map(item => props.disabled || !!item.disabled))
const focusIndex = computed(() => {
  if (selected.value >= 0 && !disabledMask.value[selected.value]) return selected.value
  return disabledMask.value.indexOf(false)
})
const colors = computed(() => ({
  '--rs-track': props.trackColor,
  '--rs-thumb': props.thumbColor,
  '--rs-ink': props.textColor,
  '--rs-ink-active': props.activeTextColor,
}))

let slots = []
let edgeL = 0
let edgeR = 0
let frame = 0
let gesture = null
let pending = -1
let observer
let motion

function draw(left, right) {
  if (!rail.value) return
  edgeL = left
  edgeR = right
  rail.value.style.setProperty('--left', `${left}px`)
  rail.value.style.setProperty('--right', `${right}px`)
}

function stop() {
  cancelAnimationFrame(frame)
  frame = 0
}

function release() {
  if (!rail.value) return
  if (gesture && rail.value.hasPointerCapture(gesture.id)) rail.value.releasePointerCapture(gesture.id)
  gesture = null
  held.value = false
  pressed.value = -1
}

function jumpTo(index) {
  stop()
  release()
  const slot = slots[index]
  draw(slot?.left ?? 0, slot?.right ?? 0)
}

function measure() {
  if (!rail.value) return
  const rect = rail.value.getBoundingClientRect()
  if (!rect.width) return
  const buttons = rail.value.querySelectorAll('button')
  const next = Array.from(buttons, button => {
    const box = button.getBoundingClientRect()
    const left = box.left - rect.left
    return { left, right: left + box.width }
  })
  buttons.forEach((button, i) => button.style.setProperty('--start', `${next[i].left}px`))
  if (next.length === slots.length && next.every((slot, i) =>
    slot.left === slots[i].left && slot.right === slots[i].right)) return
  slots = next
  jumpTo(selected.value)
}

// 两段共用一条时间线。即使跨帧错过交接点，也从该点的准确位置开始着陆。
function travel(from, to, velocity = null) {
  stop()
  const target = slots[to]
  if (!target || !slots[from] || motion.matches || props.speed <= 0) return jumpTo(to)
  const start = performance.now()
  const dir = Math.sign((target.left + target.right) / 2 - (edgeL + edgeR) / 2)
  const stretch = props.stretch / (100 * Math.sqrt(Math.abs(to - from) || 1))
  const dilate = computeDilateTargets(slots[from], target, stretch)
  const handoff = velocity === null && dir ? HANDOFF : 0
  const flick = velocity !== null && Math.abs(velocity) > FLICK
  const spring = flick ? SPRING_MOMENTUM : SPRING_UI
  const overshoot = handoff || flick ? dir * props.squash : 0
  const speed = props.speed

  function edge(origin, peak, end, squash) {
    const delta = peak - origin
    const expanded = origin + delta * cubicBezierEaseOut(handoff / DILATE)
    // 弹簧沿用缩放后的时间轴，只有指针实测速率需换算。
    const initialVelocity = handoff
      ? delta * cubicBezierSlope(handoff / DILATE) / DILATE
      : (velocity ?? 0) / speed
    return time => {
      if (time < handoff) return origin + delta * cubicBezierEaseOut(time / DILATE)
      const elapsed = time - handoff
      if (squash && elapsed >= spring.duration) {
        return stepSpring(end + squash, end, 0, SPRING_RELAX, elapsed - spring.duration).value
      }
      return stepSpring(expanded, end + squash, initialVelocity, spring, elapsed).value
    }
  }

  const left = edge(edgeL, dilate.left, target.left, dir > 0 ? overshoot : 0)
  const right = edge(edgeR, dilate.right, target.right, dir < 0 ? overshoot : 0)
  const duration = handoff + spring.duration + (overshoot ? SPRING_RELAX.duration : 0)
  function tick(now) {
    const time = Math.max(0, now - start) * speed / 1000
    if (time >= duration) {
      frame = 0
      draw(target.left, target.right)
      return
    }
    draw(left(time), right(time))
    frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
}

function select(index, velocity = null) {
  if (!props.items[index] || disabledMask.value[index]) return jumpTo(selected.value)
  const from = selected.value
  if (from !== index) {
    pending = index
    emit('update:modelValue', props.items[index].value)
    // 父级拒绝本次切换时，不能让滑块停在未选中的槽上。
    nextTick(() => {
      if (rail.value && pending === index) {
        pending = -1
        jumpTo(selected.value)
      }
    })
  }
  travel(from, index, velocity)
}

watch(selected, index => {
  if (rail.value && pending !== index) jumpTo(index)
  pending = -1
})

function pointerDown(event, index) {
  if (gesture || event.button !== 0 || disabledMask.value[index] || !slots[index]) return
  const rect = rail.value.getBoundingClientRect()
  const x = event.clientX - rect.left
  const grab = props.draggable && x >= edgeL && x <= edgeR
  try {
    rail.value.setPointerCapture(event.pointerId)
  } catch {
    // 指针可能已失效，不能在未捕获时留下抓持状态。
    return
  }
  held.value = grab
  if (grab) stop()
  else pressed.value = index
  gesture = {
    id: event.pointerId, index, grab, dragging: false,
    x: event.clientX, y: event.clientY, left: edgeL, right: edgeR,
    width: rect.width,
    hist: [{ x: event.clientX, t: event.timeStamp }],
  }
}

function pointerMove(event) {
  const g = gesture
  if (!g || g.id !== event.pointerId) return
  const dx = event.clientX - g.x
  if (!g.grab) {
    if (Math.hypot(dx, event.clientY - g.y) > SLOP) pressed.value = -1
    return
  }
  if (!g.dragging && Math.abs(dx) <= DEADZONE) return
  g.dragging = true
  g.hist.push({ x: event.clientX, t: event.timeStamp })
  while (event.timeStamp - g.hist[0].t > 100) g.hist.shift()
  const width = g.right - g.left
  const limit = g.width - width
  const left = clamp(g.left + dx, 0, limit)
  const over = rubber(g.left + dx - left, width)
  draw(left + Math.max(0, over), left + width + Math.min(0, over))
}

function pointerUp(event) {
  const g = gesture
  if (!g || g.id !== event.pointerId) return
  pointerMove(event)
  const clicked = pressed.value === g.index
  release()
  if (!g.dragging) {
    if (clicked) select(g.index)
    else if (g.grab) jumpTo(selected.value)
    return
  }
  const v = velocityOf(g.hist, event.timeStamp)
  const flick = Math.abs(v) > FLICK
  const x = (edgeL + edgeR) / 2 + (flick ? project(v, props.glide) : 0)
  let index = nearestSlot(slots, x, disabledMask.value)
  if (flick && index === selected.value && index >= 0) {
    const rtl = getComputedStyle(rail.value).direction === 'rtl'
    const dir = Math.sign(v) * (rtl ? -1 : 1)
    let next = index + dir
    while (disabledMask.value[next]) next += dir
    if (slots[next]) index = next
  }
  if (index >= 0) rail.value.children[index].focus({ preventScroll: true })
  select(index, flick ? v : 0)
}

function cancelPointer(event) {
  if (gesture?.id === event.pointerId) jumpTo(selected.value)
}

function keydown(event, index) {
  if (event.altKey || event.ctrlKey || event.metaKey) return
  const rtl = getComputedStyle(rail.value).direction === 'rtl'
  const steps = { ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1, ArrowUp: -1, ArrowDown: 1 }
  const enabled = props.items.map((_, i) => i).filter(i => !disabledMask.value[i])
  let next
  if (event.key === 'Home') next = enabled[0]
  else if (event.key === 'End') next = enabled.at(-1)
  else if (steps[event.key]) {
    next = enabled[(enabled.indexOf(index) + steps[event.key] + enabled.length) % enabled.length]
  } else return
  event.preventDefault()
  release()
  rail.value.children[next].focus()
  select(next)
}

function observeSlots() {
  observer.disconnect()
  observer.observe(rail.value)
  for (const button of rail.value.querySelectorAll('button')) observer.observe(button)
  measure()
}

function motionChanged() {
  if (motion.matches) jumpTo(selected.value)
}

watch(() => props.items.map(item => item.value), observeSlots, { flush: 'post' })
onMounted(() => {
  motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  motion.addEventListener('change', motionChanged)
  observer = new ResizeObserver(measure)
  observeSlots()
  document.fonts?.ready.then(measure)
})
onBeforeUnmount(() => {
  stop()
  release()
  observer.disconnect()
  motion.removeEventListener('change', motionChanged)
})
</script>

<template>
  <div class="rubber-segment" :role="role" :style="colors">
    <div
      ref="rail"
      class="rubber-segment__rail"
      :data-held="held || undefined"
      :style="{ gridTemplateColumns: `repeat(${items.length}, ${equalSlots ? '1fr' : 'auto'})` }"
      @pointermove="pointerMove"
      @pointerup="pointerUp"
      @pointercancel="cancelPointer"
      @lostpointercapture="cancelPointer"
    >
      <button
        v-for="(item, index) in items" :key="item.value"
        type="button" class="rubber-segment__button" :style="{ gridColumn: index + 1 }"
        :role="tabs ? 'tab' : 'radio'" :title="item.title"
        :aria-selected="tabs ? index === selected : undefined"
        :aria-checked="tabs ? undefined : index === selected"
        :disabled="disabledMask[index]" :tabindex="index === focusIndex ? 0 : -1"
        :data-draggable="draggable && !disabledMask[index] && selected === index || undefined"
        :data-pressed="pressed === index || undefined"
        @pointerdown="pointerDown($event, index)"
        @keydown="keydown($event, index)"
        @click="!$event.detail && select(index)"
      >
        <span class="rubber-segment__face">
          <slot name="item" :item="item" :active="false">{{ item.label }}</slot>
        </span>
      </button>
      <div class="rubber-segment__thumb" aria-hidden="true">
        <span v-for="item in items" :key="item.value" class="rubber-segment__face">
          <slot name="item" :item="item" :active="true">{{ item.label }}</slot>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rubber-segment {
  display: inline-grid;
  box-sizing: border-box;
  height: var(--rs-h, 34px);
  padding: var(--rs-inset, 2px);
  border-radius: var(--rs-radius, 10px);
  background: var(--rs-track, transparent);
  font-size: var(--rs-font, 12px);
  user-select: none;
}
.rubber-segment__rail {
  --left: 0px;
  --right: 0px;
  --round: var(--rs-thumb-radius, 8px);
  position: relative;
  display: grid;
  grid-template-rows: 100%;
  column-gap: var(--rs-gap, 2px);
  touch-action: pan-y;
}
.rubber-segment__button {
  grid-row: 1;
  min-width: var(--rs-min, 0px);
  padding: 0;
  border: 0;
  border-radius: var(--round);
  font: inherit;
  font-weight: var(--rs-weight, 500);
  color: var(--rs-ink, inherit);
  background: transparent;
  opacity: var(--rs-idle, 1);
  cursor: pointer;
}
.rubber-segment__button:enabled:hover {
  color: var(--rs-hover-ink, var(--rs-ink, inherit));
  opacity: var(--rs-hover, 1);
}
.rubber-segment__button:enabled:hover .rubber-segment__face { background: var(--rs-hover-bg, transparent); }
.rubber-segment__button[data-draggable] { cursor: grab; }
.rubber-segment__button:disabled { cursor: not-allowed; opacity: 0.45; }
.rubber-segment__rail[data-held],
.rubber-segment__rail[data-held] .rubber-segment__button { cursor: grabbing; }
.rubber-segment__button:focus-visible {
  position: relative;
  z-index: 1;
  outline: 2px solid var(--rs-focus, currentColor);
  outline-offset: -2px;
}
.rubber-segment__face {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-width: 0;
  box-sizing: border-box;
  gap: 4px;
  padding: 0 var(--rs-pad, 0px);
  white-space: nowrap;
  border-radius: var(--round);
}
/* 半透明滑块下挖去原字，避免不同字重叠印。阴影单独绘制，不被裁切。 */
.rubber-segment__button .rubber-segment__face {
  --cut-l: calc(var(--left) - var(--start, 0px));
  --cut-r: calc(var(--right) - var(--start, 0px));
  -webkit-mask-image: linear-gradient(to right, black var(--cut-l), transparent var(--cut-l) var(--cut-r), black var(--cut-r));
  mask-image: linear-gradient(to right, black var(--cut-l), transparent var(--cut-l) var(--cut-r), black var(--cut-r));
}
.rubber-segment__rail::before {
  content: '';
  position: absolute;
  inset: 0 calc(100% - var(--right)) 0 var(--left);
  border-radius: var(--round);
  box-shadow: var(--rs-thumb-shadow, none);
  pointer-events: none;
}
.rubber-segment__thumb {
  grid-row: 1;
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: subgrid;
  color: var(--rs-ink-active, inherit);
  font-weight: var(--rs-weight-active, 600);
  background: var(--rs-thumb, transparent);
  clip-path: inset(0 calc(100% - var(--right)) 0 var(--left) round var(--round));
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .rubber-segment__button .rubber-segment__face { transition: transform 140ms cubic-bezier(0.23, 1, 0.32, 1); }
  .rubber-segment__button[data-pressed] .rubber-segment__face { transform: scale(0.96); }
}
</style>
