<template>
  <div
    v-if="isForCurrentBook"
    class="reader-tts-overlay"
    :class="{ 'is-chrome-visible': ui.readerChromeVisible, 'is-vertical': isVertical }"
  >
    <Transition name="tts-return-pill">
      <button
        v-if="tts.followPaused"
        type="button"
        class="reader-tts-return-pill"
        :aria-label="t('回到朗读位置')"
        @pointerdown.stop
        @touchstart.stop
        @click.stop="tts.returnToSpeakingPosition()"
      >
        <MdIcon name="graphic_eq" :size="16" />
        <span>{{ t('回到朗读位置') }}</span>
      </button>
    </Transition>
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 阅读页「回到朗读位置」浮动胶囊
   ----------------------------------------------------------------------------
   主播控已迁移至可拖动悬浮胶囊 TtsFloatingBar.vue；此处仅保留独立固定在
   底部居中偏上的定位回跳胶囊，避免随拖放撞边或裁切。
   ========================================================================== */

import { computed } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useUiStore } from '../stores/ui.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdIcon from './MdIcon.vue';

const reader = useReaderStore();
const tts = useTtsStore();
const ui = useUiStore();
const { t } = useI18n();

const isForCurrentBook = computed(() => (
  tts.isActive && Boolean(reader.currentBook?.id) && tts.bookId === reader.currentBook?.id
));
const isVertical = computed(() => reader.layoutConfig.direction === 'vertical');
</script>

<style scoped>
.reader-tts-overlay {
  position: absolute;
  right: 0;
  bottom: calc(18px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  left: 0;
  z-index: 36;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-inline: 12px;
  pointer-events: none;
  transition: transform 220ms var(--md-ease-emphasized);
}

.reader-tts-overlay.is-chrome-visible:not(.is-vertical) {
  bottom: calc(68px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
}

.reader-tts-return-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 45%, transparent);
  border-radius: 999px;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  pointer-events: auto;
  box-shadow:
    0 1px 3px -1px color-mix(in oklab, var(--md-shadow-color-soft) 10%, transparent),
    0 6px 16px -8px color-mix(in oklab, var(--md-shadow-color-soft) 16%, transparent);
  transition:
    transform 160ms var(--md-ease-emphasized),
    background-color 160ms var(--md-ease-emphasized);
}

.reader-tts-return-pill:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.tts-return-pill-enter-active,
.tts-return-pill-leave-active {
  transition:
    opacity 180ms var(--md-ease-emphasized),
    transform 180ms var(--md-ease-emphasized);
}

.tts-return-pill-enter-from,
.tts-return-pill-leave-to {
  opacity: 0;
  transform: translate3d(0, 8px, 0) scale(0.96);
}

@media (hover: hover) and (pointer: fine) {
  .reader-tts-return-pill:hover {
    background: color-mix(in oklab, var(--md-primary-container) 90%, var(--md-on-primary-container));
  }
}

@media (max-width: 899px) {
  .reader-tts-overlay.is-chrome-visible:not(.is-vertical) {
    bottom: calc(64px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
}

@media (prefers-reduced-motion: reduce) {
  .reader-tts-overlay,
  .reader-tts-return-pill,
  .tts-return-pill-enter-active,
  .tts-return-pill-leave-active {
    transition: none;
  }
}
</style>
