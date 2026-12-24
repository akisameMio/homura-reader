<template>
  <div class="tts-island-panel">
    <div class="tts-island-head">
      <div class="tts-island-cover" :class="{ 'has-cover': Boolean(tts.bookCover) }">
        <img v-if="tts.bookCover" :src="tts.bookCover" :alt="tts.bookTitle" draggable="false" />
        <MdIcon v-else :name="tts.isPlaying ? 'graphic_eq' : 'headphones'" :size="20" />
      </div>
      <div class="tts-island-meta">
        <p class="tts-island-book" :title="tts.bookTitle">{{ tts.bookTitle || t('未知书籍') }}</p>
        <p class="tts-island-chapter" :title="tts.chapterTitle">{{ tts.chapterTitle || t('正在听书') }}</p>
      </div>
      <span v-if="sleepLabel" class="tts-island-sleep">
        <MdIcon name="bedtime" :size="13" />
        <span class="tts-island-tabular">{{ sleepLabel }}</span>
      </span>
    </div>

    <p v-if="tts.currentText" class="tts-island-excerpt">{{ tts.currentText }}</p>
    <p v-if="tts.status === 'error' && tts.errorMessage" class="tts-island-error" role="alert">{{ tts.errorMessage }}</p>

    <div class="tts-island-progress">
      <div
        class="tts-island-scrubber"
        :style="{
          '--tts-progress': `${progressPercent}%`,
          '--tts-buffered': `${bufferedPercent}%`
        }"
      >
        <div class="tts-island-bar" aria-hidden="true">
          <span class="tts-island-bar-buffered"></span>
          <span class="tts-island-bar-fill"></span>
        </div>
        <input
          v-if="tts.segmentsCount > 1"
          class="tts-island-range"
          type="range"
          :min="0"
          :max="Math.max(0, tts.segmentsCount - 1)"
          :step="1"
          :value="tts.segmentIndex"
          :aria-label="t('朗读进度')"
          @change="onSeekChange"
        />
      </div>
      <div class="tts-island-controls">
        <span class="tts-island-count tts-island-tabular">{{ sentenceCounter }} · {{ progressPercent }}%</span>
        <div class="tts-island-steps">
          <MdIconButton
            ref="prevBtnRef"
            class="tts-island-step-btn"
            :disabled="!tts.hasPrevSentence"
            :title="t('上一句')"
            :aria-label="t('上一句')"
            @click="tts.prevSentence()"
          >
            <MdIcon name="skip_previous" :size="19" />
          </MdIconButton>
          <MdIconButton
            class="tts-island-step-btn"
            :disabled="!tts.hasNextSentence"
            :title="t('下一句')"
            :aria-label="t('下一句')"
            @click="tts.nextSentence()"
          >
            <MdIcon name="skip_next" :size="19" />
          </MdIconButton>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 桌面灵动胶囊听书面板
   ----------------------------------------------------------------------------
   作为 DesktopIsland 的 'tts' surface 内容组件：主行动按钮（播放/暂停）复用
   外壳的 #homura-island-action 节点，停止与打开阅读放在 footer 辅助区。
   ========================================================================== */

import { computed, shallowRef } from 'vue';
import { useTtsStore } from '../stores/tts.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';

const tts = useTtsStore();
const { t } = useI18n();
const prevBtnRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);

const progressPercent = computed(() => Math.round(Math.min(1, Math.max(0, tts.chapterProgressRatio)) * 100));
const bufferedPercent = computed(() => Math.round(Math.min(1, Math.max(0, tts.chapterBufferedRatio)) * 100));

function onSeekChange(event: Event) {
  const val = Number((event.target as HTMLInputElement).value);
  if (Number.isFinite(val)) {
    void tts.seekToSegment(Math.round(val));
  }
}
const sentenceCounter = computed(() => (
  tts.segmentsCount > 0 ? `${tts.segmentIndex + 1} / ${tts.segmentsCount}` : '—'
));
const sleepLabel = computed(() => {
  if (tts.sleepTimerMode === 'off') return '';
  if (tts.sleepTimerMode === 'chapter') return t('本章');
  const totalSec = Math.max(0, Math.ceil(tts.sleepTimerRemainingMs / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
});

const primaryAction = computed(() => ({
  label: tts.isPlaying ? t('暂停') : t('继续'),
  icon: tts.isPlaying ? 'pause' : 'play_arrow',
  variant: 'primary',
  disabled: false
}));

function runPrimaryAction() {
  void tts.togglePlayPause();
}

function focusInitial(fallback?: HTMLElement | null) {
  const btn = prevBtnRef.value?.button;
  if (btn && !btn.disabled) {
    btn.focus({ preventScroll: true });
    return;
  }
  fallback?.focus({ preventScroll: true });
}

defineExpose({
  primaryAction,
  runPrimaryAction,
  focusInitial
});
</script>

<style scoped>
.tts-island-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 2px;
}

.tts-island-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.tts-island-cover {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 58px;
  overflow: hidden;
  border-radius: 10px;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.tts-island-cover.has-cover {
  background: var(--md-surface-low);
}

.tts-island-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.tts-island-meta {
  flex: 1;
  min-width: 0;
}

.tts-island-book {
  margin: 0;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 650;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-island-chapter {
  margin: 3px 0 0;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-island-sleep {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 999px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-size: 11px;
  font-weight: 600;
}

.tts-island-excerpt {
  margin: 0;
  padding: 10px 12px;
  border-radius: 14px;
  background: var(--md-surface);
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.tts-island-error {
  margin: 0;
  padding: 8px 10px;
  border-radius: 12px;
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.tts-island-progress {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tts-island-scrubber {
  position: relative;
  display: flex;
  align-items: center;
  height: 18px;
}

.tts-island-bar {
  position: relative;
  width: 100%;
  height: 5px;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}

.tts-island-bar-buffered {
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--tts-buffered, 0%);
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-primary) 26%, transparent);
  transition: width 220ms var(--md-ease-emphasized);
}

.tts-island-bar-fill {
  position: relative;
  display: block;
  width: var(--tts-progress, 0%);
  height: 100%;
  border-radius: 999px;
  background: var(--md-primary);
  transition: width 180ms var(--md-ease-emphasized);
}

.tts-island-range {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}

.tts-island-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.tts-island-count {
  color: var(--md-on-surface-variant);
  font-size: 11px;
}

.tts-island-steps {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.tts-island-step-btn {
  width: 34px;
  height: 34px;
  color: var(--md-on-surface);
}

.tts-island-step-btn:disabled {
  opacity: 0.32;
}

.tts-island-tabular {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

@media (prefers-reduced-motion: reduce) {
  .tts-island-bar-buffered,
  .tts-island-bar-fill {
    transition: none;
  }
}
</style>
