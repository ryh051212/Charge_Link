<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

// v13 大标题右侧雾化玻璃范围选择胶囊下拉菜单
const props = defineProps({
  modelValue: {
    type: String,
    default: '',
  },
  options: {
    type: Array,
    default: () => [], // Array<{ value: string, label: string }>
  },
  ariaLabel: {
    type: String,
    default: '选择范围',
  },
})

const emit = defineEmits(['update:modelValue'])

const wrapRef = ref(null)
const open = ref(false)

const currentOption = computed(() => (
  props.options.find(opt => opt.value === props.modelValue) || props.options[0] || { value: '', label: '' }
))

function pickOption(val) {
  open.value = false
  emit('update:modelValue', val)
}

function handleDocClick(event) {
  if (!open.value || !wrapRef.value) return
  if (!wrapRef.value.contains(event.target)) {
    open.value = false
  }
}

function handleKeydown(event) {
  if (open.value && event.key === 'Escape') {
    open.value = false
  }
}

onMounted(() => {
  document.addEventListener('click', handleDocClick)
  document.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', handleDocClick)
  document.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <div ref="wrapRef" class="ib-page-scope-wrap">
    <button
      type="button"
      class="ib-page-scope-btn"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-label="props.ariaLabel"
      @click.stop="open = !open"
    >
      <span>{{ currentOption.label }}</span>
      <span class="ib-page-scope-caret" aria-hidden="true">
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 4.5 6 7.5l3-3" />
        </svg>
      </span>
    </button>

    <div v-if="open" class="ib-pop-menu is-left" role="listbox">
      <button
        v-for="opt in props.options"
        :key="opt.value"
        type="button"
        class="ib-mi"
        :class="{ 'is-cur': opt.value === props.modelValue }"
        role="option"
        :aria-selected="opt.value === props.modelValue"
        @click="pickOption(opt.value)"
      >
        <span
          class="ib-dot"
          :class="opt.value === props.modelValue ? 'accent' : ''"
          :style="opt.value === props.modelValue ? undefined : { opacity: 0.25 }"
        ></span>
        <span>{{ opt.label }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.ib-page-scope-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
}

.ib-page-scope-btn {
  height: 30px;
  padding: 0 11px 0 12px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-glass-seg-bg);
  border: 1px solid var(--ib-glass-seg-border);
  box-shadow: var(--ib-glass-seg-shadow);
  backdrop-filter: blur(18px) saturate(175%);
  -webkit-backdrop-filter: blur(18px) saturate(175%);
  color: var(--ib-text-primary);
  font-size: 12px;
  font-weight: 620;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 140ms var(--ib-ease-out), color 140ms var(--ib-ease-out), background-color 140ms var(--ib-ease-out);
}

.ib-page-scope-btn:hover {
  background: var(--ib-glass-seg-hover);
  color: var(--ib-text-primary);
}

.ib-page-scope-caret {
  color: var(--ib-text-secondary);
  display: inline-flex;
  align-items: center;
}
</style>
