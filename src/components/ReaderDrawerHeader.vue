<template>
  <div
    v-if="isCompact"
    data-sheet-drag-handle
    class="mobile-sheet-drag-zone h-9 flex shrink-0 cursor-grab touch-none select-none items-center justify-center active:cursor-grabbing"
    :class="{ 'is-prominent': prominent }"
    @pointerdown="$emit('drag-start', $event)"
    @pointermove="$emit('drag-move', $event)"
    @pointerup="$emit('drag-end', $event)"
    @pointercancel="$emit('drag-cancel', $event)"
  >
    <span class="h-1 w-8 rounded-full bg-[var(--md-outline-variant)]"></span>
  </div>

  <header class="md-drawer-header" :class="{ 'is-prominent': prominent, 'has-inline-tabs': inlineTabs }">
    <div class="md-drawer-heading">
      <h2 :id="titleId" class="md-drawer-title">
        <Transition v-if="animateTitle" :name="titleTransitionName" mode="out-in">
          <span :key="title" class="md-drawer-title-text">{{ title }}</span>
        </Transition>
        <template v-else>{{ title }}</template>
      </h2>
      <MdFadeText v-if="subtitle" tag="p" class="md-drawer-subtitle">{{ subtitle }}</MdFadeText>
    </div>
    <MdIconButton
      type="button"
      class="md-icon-button"
      :aria-label="t(backLabel || closeLabel)"
      :disabled="closeDisabled"
      @click="backLabel ? $emit('back') : $emit('close')"
    >
      <MdIcon :name="backLabel ? 'arrow_back' : 'close'" />
    </MdIconButton>
    <slot name="status" />
  </header>
</template>

<script setup lang="ts">
import { computed, type PropType } from 'vue';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import { useI18n } from '../composables/useI18n.ts';
import MdFadeText from './MdFadeText.vue';

const { t } = useI18n();

const props = defineProps({
  isCompact: { type: Boolean, default: false },
  prominent: { type: Boolean, default: false },
  inlineTabs: { type: Boolean, default: false },
  title: { type: String, required: true },
  subtitle: { type: String, default: '' },
  titleId: { type: String, required: true },
  closeLabel: { type: String, default: '关闭' },
  backLabel: { type: String, default: '' },
  closeDisabled: { type: Boolean, default: false },
  animateTitle: { type: Boolean, default: false },
  titleDirection: { type: String as PropType<'forward' | 'backward' | ''>, default: '' }
});

defineEmits(['close', 'back', 'drag-start', 'drag-move', 'drag-end', 'drag-cancel']);

const titleTransitionName = computed(() => {
  if (props.titleDirection === 'forward') return 'md-drawer-title-forward';
  if (props.titleDirection === 'backward') return 'md-drawer-title-backward';
  return 'md-drawer-title-swap';
});
</script>

<style scoped>
.mobile-sheet-drag-zone.is-prominent { height: 24px; }
.md-drawer-header.is-prominent {
  min-height: 92px;
  gap: 12px;
  padding: 22px 20px;
}
.is-prominent .md-drawer-title { font-size: 22px; }
.md-drawer-title-text { display: inline-block; }
.md-drawer-title-swap-enter-active,
.md-drawer-title-forward-enter-active,
.md-drawer-title-backward-enter-active {
  transition:
    opacity 190ms var(--md-ease-emphasized),
    transform 190ms var(--md-ease-emphasized);
}
.md-drawer-title-swap-leave-active,
.md-drawer-title-forward-leave-active,
.md-drawer-title-backward-leave-active {
  transition:
    opacity 100ms var(--md-ease-emphasized),
    transform 100ms var(--md-ease-emphasized);
}
.md-drawer-title-swap-enter-from {
  opacity: 0;
  transform: translate3d(0, 4px, 0);
}
.md-drawer-title-swap-leave-to {
  opacity: 0;
  transform: translate3d(0, -3px, 0);
}
.md-drawer-title-forward-enter-from {
  opacity: 0;
  transform: translate3d(14px, 0, 0);
}
.md-drawer-title-forward-leave-to {
  opacity: 0;
  transform: translate3d(-10px, 0, 0);
}
.md-drawer-title-backward-enter-from {
  opacity: 0;
  transform: translate3d(-14px, 0, 0);
}
.md-drawer-title-backward-leave-to {
  opacity: 0;
  transform: translate3d(10px, 0, 0);
}
@media (prefers-reduced-motion: reduce) {
  .md-drawer-title-swap-enter-active,
  .md-drawer-title-swap-leave-active,
  .md-drawer-title-forward-enter-active,
  .md-drawer-title-forward-leave-active,
  .md-drawer-title-backward-enter-active,
  .md-drawer-title-backward-leave-active {
    transition: none;
  }
  .md-drawer-title-swap-enter-from,
  .md-drawer-title-swap-leave-to,
  .md-drawer-title-forward-enter-from,
  .md-drawer-title-forward-leave-to,
  .md-drawer-title-backward-enter-from,
  .md-drawer-title-backward-leave-to {
    transform: none;
  }
}
.is-prominent .md-icon-button {
  --icon-button-background: var(--md-surface);
  order: -1;
  width: 48px;
  height: 48px;
  flex: none;
}
.md-drawer-header.has-inline-tabs { gap: 8px; padding-inline: 16px; }
.has-inline-tabs .md-drawer-title { font-size: 20px; white-space: nowrap; }
.has-inline-tabs .md-icon-button { width: 44px; height: 44px; }
@media (max-width: 899px) {
  .md-drawer-header.is-prominent {
    min-height: 76px;
    padding-block: 12px 16px;
  }
}
@media (min-width: 900px) {
  .is-side-left .md-drawer-header.is-prominent .md-icon-button {
    order: 2;
  }
  .is-side-left .md-drawer-header.is-prominent > :not(.md-drawer-heading):not(.md-icon-button) {
    order: 1;
  }
  html[data-window-controls="right"] .md-drawer:not(.is-side-left) .md-drawer-header.is-prominent {
    padding-top: calc(22px + var(--homura-window-titlebar-inset));
  }
}
</style>
