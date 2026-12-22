<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="tts-context-layer"
      @pointerdown.stop="close"
      @contextmenu.prevent="close"
    >
      <div
        ref="menuRef"
        class="tts-context-menu"
        :style="menuStyle"
        role="menu"
        :aria-label="t('听书操作')"
        @pointerdown.stop
      >
        <button
          type="button"
          class="tts-context-item"
          role="menuitem"
          @click="emit('start')"
        >
          <MdIcon name="record_voice_over" :size="18" />
          <span>{{ t('从此处朗读') }}</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

const props = defineProps<{
  open: boolean;
  x: number;
  y: number;
}>();

const emit = defineEmits<{
  start: [];
  close: [];
}>();

const { t } = useI18n();

const menuStyle = computed(() => {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
  const menuW = 152;
  const menuH = 44;
  const left = Math.max(8, Math.min(vw - menuW - 8, props.x));
  const top = Math.max(8, Math.min(vh - menuH - 8, props.y));
  return { left: `${left}px`, top: `${top}px` };
});

function close() {
  emit('close');
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
  }
}

watch(
  () => props.open,
  open => {
    if (open) {
      window.addEventListener('keydown', onKeydown, true);
      window.addEventListener('resize', close);
    } else {
      window.removeEventListener('keydown', onKeydown, true);
      window.removeEventListener('resize', close);
    }
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true);
  window.removeEventListener('resize', close);
});
</script>

<style scoped>
.tts-context-layer {
  position: fixed;
  inset: 0;
  z-index: 60;
}

.tts-context-menu {
  position: fixed;
  min-width: 140px;
  padding: 5px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  border-radius: 14px;
  background: var(--md-surface-container);
  color: var(--md-on-surface);
  box-shadow:
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent),
    0 12px 28px -10px color-mix(in oklab, var(--md-shadow-color-soft) 40%, transparent);
}

.tts-context-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 6px 12px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--md-on-surface);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms var(--md-ease-emphasized);
}

.tts-context-item:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

@media (hover: hover) and (pointer: fine) {
  .tts-context-item:hover {
    background: color-mix(in oklab, var(--md-primary-container) 56%, transparent);
  }
}

@media (pointer: coarse) {
  .tts-context-item {
    min-height: 44px;
    padding: 8px 14px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tts-context-item {
    transition: none;
  }
}
</style>
