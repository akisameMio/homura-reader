<template>
  <Teleport to="#homura-mobile-nav-root">
    <Transition name="tts-mini">
      <div
        v-if="visible"
        class="tts-mini-player"
        :class="{ 'is-docked': isDocked }"
        role="region"
        :aria-label="t('正在听书')"
      >
        <div class="tts-mini-progress" aria-hidden="true">
          <span class="tts-mini-progress-fill" :style="{ width: `${progressPercent}%` }"></span>
        </div>

        <button
          type="button"
          class="tts-mini-info"
          :aria-label="t('打开正在朗读的书籍：{0}', { 0: tts.bookTitle })"
          @click="tts.openListeningBookInReader()"
        >
          <span class="tts-mini-cover" :class="{ 'has-cover': Boolean(tts.bookCover) }">
            <img v-if="tts.bookCover" :src="tts.bookCover" alt="" draggable="false" />
            <MdIcon v-else :name="tts.isPlaying ? 'graphic_eq' : 'headphones'" :size="18" />
          </span>
          <span class="tts-mini-text">
            <span class="tts-mini-title">{{ tts.bookTitle || t('未知书籍') }}</span>
            <span class="tts-mini-sub">{{ tts.currentText || tts.chapterTitle || t('正在听书') }}</span>
          </span>
        </button>

        <div class="tts-mini-actions">
          <MdIconButton
            class="tts-mini-btn is-primary"
            :aria-label="tts.isPlaying ? t('暂停') : t('播放')"
            @click="tts.togglePlayPause()"
          >
            <MdIcon :name="tts.isPlaying ? 'pause' : 'play_arrow'" :size="20" filled />
          </MdIconButton>
          <MdIconButton
            class="tts-mini-btn"
            :disabled="!tts.hasNextSentence"
            :aria-label="t('下一句')"
            @click="tts.nextSentence()"
          >
            <MdIcon name="skip_next" :size="19" />
          </MdIconButton>
          <MdIconButton
            class="tts-mini-btn"
            :aria-label="t('停止听书')"
            @click="tts.stop()"
          >
            <MdIcon name="close" :size="18" />
          </MdIconButton>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 手机端全局听书迷你播放器
   ----------------------------------------------------------------------------
   仅在窄屏（<900px）且退出阅读器时悬浮在底部导航上方，兼容 floating 与
   docked 两种底栏高度并响应安全区。
   ========================================================================== */

import { computed } from 'vue';
import { useThemeStore } from '../stores/theme.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';

defineProps<{
  visible: boolean;
}>();

const theme = useThemeStore();
const tts = useTtsStore();
const { t } = useI18n();

const isDocked = computed(() => theme.mobileNavStyle === 'docked');
const progressPercent = computed(() => Math.round(Math.min(1, Math.max(0, tts.chapterProgressRatio)) * 100));
</script>

<style scoped>
.tts-mini-player {
  position: absolute;
  right: 20px;
  bottom: calc(var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)) + 80px);
  left: 20px;
  z-index: 41;
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 560px;
  height: 58px;
  margin-inline: auto;
  padding: 6px 8px 6px 10px;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 48%, transparent);
  border-radius: 20px;
  background: var(--md-surface-container);
  color: var(--md-on-surface);
  box-shadow:
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent),
    0 14px 30px -14px color-mix(in oklab, var(--md-shadow-color-soft) 44%, transparent);
  pointer-events: auto;
}

.tts-mini-player.is-docked {
  right: 12px;
  bottom: calc(var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)) + 76px);
  left: 12px;
}

.tts-mini-progress {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 2px;
  background: color-mix(in oklab, var(--md-outline-variant) 35%, transparent);
  pointer-events: none;
}

.tts-mini-progress-fill {
  display: block;
  height: 100%;
  background: var(--md-primary);
  transition: width 220ms var(--md-ease-emphasized);
}

.tts-mini-info {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 10px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.tts-mini-info:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
  border-radius: 12px;
}

.tts-mini-cover {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 44px;
  overflow: hidden;
  border-radius: 8px;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.tts-mini-cover.has-cover {
  background: var(--md-surface-low);
}

.tts-mini-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.tts-mini-text {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.tts-mini-title {
  overflow: hidden;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-mini-sub {
  overflow: hidden;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-mini-actions {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 2px;
}

.tts-mini-btn {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  color: var(--md-on-surface);
}

.tts-mini-btn.is-primary {
  --icon-button-background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.tts-mini-btn:disabled {
  opacity: 0.35;
}

.tts-mini-enter-active,
.tts-mini-leave-active {
  transition:
    opacity 200ms var(--md-ease-emphasized),
    transform 220ms var(--md-ease-emphasized);
}

.tts-mini-enter-from,
.tts-mini-leave-to {
  opacity: 0;
  transform: translate3d(0, 14px, 0) scale(0.96);
}

@media (prefers-reduced-motion: reduce) {
  .tts-mini-progress-fill,
  .tts-mini-enter-active,
  .tts-mini-leave-active {
    transition: none;
  }
}
</style>
