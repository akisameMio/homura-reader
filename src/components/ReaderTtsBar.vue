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
        <MdIcon name="my_location" :size="16" />
        <span>{{ t('回到朗读位置') }}</span>
      </button>
    </Transition>

    <Transition name="tts-bar-pop">
      <section
        v-if="ui.readerChromeVisible"
        class="reader-tts-bar"
        role="region"
        :aria-label="t('听书控制')"
        @pointerdown.stop
        @touchstart.stop
        @click.stop
      >
        <!-- 顶行：章节朗读进度条 + 预缓冲指示 + 句段计数 -->
        <div v-if="tts.segmentsCount > 0" class="reader-tts-progress-row">
          <span class="reader-tts-counter reader-tts-tabular">
            {{ displaySegmentIndex + 1 }} / {{ tts.segmentsCount }}
          </span>

          <div
            class="reader-tts-scrubber"
            :class="{ 'is-dragging': scrubbing }"
            :style="{
              '--tts-progress': `${displayPercent}%`,
              '--tts-buffered': `${bufferedPercent}%`
            }"
          >
            <div class="reader-tts-track" aria-hidden="true">
              <span class="reader-tts-track-buffered"></span>
              <span class="reader-tts-track-fill"></span>
              <span class="reader-tts-track-thumb"></span>
            </div>
            <input
              class="reader-tts-range-input"
              type="range"
              :min="0"
              :max="Math.max(0, tts.segmentsCount - 1)"
              :step="1"
              :value="displaySegmentIndex"
              :aria-label="t('朗读进度')"
              :aria-valuetext="t('第 {0} / {1} 句', { 0: displaySegmentIndex + 1, 1: tts.segmentsCount })"
              @pointerdown="onScrubStart"
              @input="onScrubInput"
              @change="onScrubCommit"
              @pointerup="onScrubEnd"
              @pointercancel="onScrubEnd"
              @blur="onScrubEnd"
            />
          </div>

          <span
            class="reader-tts-status-pill reader-tts-tabular"
            :class="{ 'is-loading': tts.status === 'loading' }"
          >
            <template v-if="tts.status === 'loading'">{{ t('合成中…') }}</template>
            <template v-else>{{ displayPercent }}%</template>
          </span>
        </div>

        <!-- 底行：播控 + 角色音色快捷入口 + 语速 + 设置/停止 -->
        <div class="reader-tts-controls-row">
          <MdIconButton
            class="reader-tts-btn"
            :disabled="!tts.hasPrevSentence"
            :title="t('上一句 ([)')"
            :aria-label="t('上一句')"
            @click="tts.prevSentence()"
          >
            <MdIcon name="skip_previous" :size="19" />
          </MdIconButton>

          <MdIconButton
            class="reader-tts-btn is-primary"
            :title="tts.isPlaying ? t('暂停 (R)') : t('播放 (R)')"
            :aria-label="tts.isPlaying ? t('暂停') : t('播放')"
            @click="tts.togglePlayPause()"
          >
            <MdIcon :name="tts.isPlaying ? 'pause' : 'play_arrow'" :size="20" filled />
          </MdIconButton>

          <MdIconButton
            class="reader-tts-btn"
            :disabled="!tts.hasNextSentence"
            :title="t('下一句 (])')"
            :aria-label="t('下一句')"
            @click="tts.nextSentence()"
          >
            <MdIcon name="skip_next" :size="19" />
          </MdIconButton>

          <span class="reader-tts-divider" aria-hidden="true"></span>

          <button
            type="button"
            class="reader-tts-chip is-voice"
            :title="t('切换角色音色')"
            :aria-label="t('切换角色音色')"
            @click="ui.openTts('voices')"
          >
            <MdIcon name="record_voice_over" :size="14" />
            <span class="reader-tts-voice-name">{{ activeVoiceLabel }}</span>
          </button>

          <div class="reader-tts-rate-group">
            <button
              v-if="!isCompact"
              type="button"
              class="reader-tts-rate-step"
              :disabled="tts.settings.rate <= TTS_RATE_MIN"
              :aria-label="t('降低语速')"
              @click="adjustRate(-0.1)"
            >−</button>
            <button
              type="button"
              class="reader-tts-chip"
              :title="t('切换语速')"
              :aria-label="t('语速 {0} 倍', { 0: rateLabel })"
              @click="cycleRate"
            >
              <MdIcon v-if="isCompact" name="speed" :size="15" />
              <span class="reader-tts-tabular">{{ rateLabel }}×</span>
            </button>
            <button
              v-if="!isCompact"
              type="button"
              class="reader-tts-rate-step"
              :disabled="tts.settings.rate >= TTS_RATE_MAX"
              :aria-label="t('提高语速')"
              @click="adjustRate(0.1)"
            >+</button>
          </div>

          <button
            v-if="sleepBadge"
            type="button"
            class="reader-tts-chip is-sleep"
            :title="t('定时关闭')"
            :aria-label="t('定时关闭：{0}', { 0: sleepBadge })"
            @click="ui.openTts('main')"
          >
            <MdIcon name="bedtime" :size="14" />
            <span class="reader-tts-tabular">{{ sleepBadge }}</span>
          </button>

          <span class="reader-tts-divider" aria-hidden="true"></span>

          <MdIconButton
            class="reader-tts-btn"
            :class="{ 'is-active': ui.ttsOpen }"
            :title="t('听书设置')"
            :aria-label="t('听书设置')"
            aria-haspopup="dialog"
            aria-controls="reader-tts-drawer"
            :aria-expanded="ui.ttsOpen"
            @click="ui.toggleTts()"
          >
            <MdIcon name="tune" :size="18" />
          </MdIconButton>

          <MdIconButton
            class="reader-tts-btn"
            :title="t('停止听书')"
            :aria-label="t('停止听书')"
            @click="tts.stop()"
          >
            <MdIcon name="stop" :size="19" />
          </MdIconButton>
        </div>
      </section>
    </Transition>
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 阅读页听书浮动控制条
   ----------------------------------------------------------------------------
   z-36 高于手势层 z-30 与底栏 z-35；主控制条随阅读工具栏显隐，集成可拖拽
   章节朗读进度条（含预缓冲轨）、角色音色快捷切换与播控；拖拽期间通过
   ui.pinChrome() 钉住工具栏避免自动隐藏打断操作。
   ========================================================================== */

import { computed, onBeforeUnmount, ref } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useUiStore } from '../stores/ui.ts';
import { useViewport } from '../composables/useViewport.ts';
import { useI18n } from '../composables/useI18n.ts';
import { TTS_RATE_MAX, TTS_RATE_MIN } from '../services/ttsSettings.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';

const QUICK_RATES = [0.75, 1.0, 1.25, 1.5, 2.0];

const reader = useReaderStore();
const tts = useTtsStore();
const ui = useUiStore();
const { isCompact } = useViewport();
const { t } = useI18n();

const scrubbing = ref(false);
const scrubTargetIndex = ref(0);

const isForCurrentBook = computed(() => (
  tts.isActive && Boolean(reader.currentBook?.id) && tts.bookId === reader.currentBook?.id
));
const isVertical = computed(() => reader.layoutConfig.direction === 'vertical');
const rateLabel = computed(() => Number(tts.settings.rate).toFixed(2).replace(/\.?0+$/, ''));

const activeVoiceLabel = computed(() => (
  tts.activeVoicePack?.character || tts.activeProvider?.name || t('角色音色')
));

const displaySegmentIndex = computed(() => (
  scrubbing.value ? scrubTargetIndex.value : tts.segmentIndex
));

const displayPercent = computed(() => {
  if (tts.segmentsCount <= 0) return 0;
  if (scrubbing.value) {
    return Math.round((scrubTargetIndex.value / Math.max(1, tts.segmentsCount - 1)) * 100);
  }
  return Math.round(Math.min(1, Math.max(0, tts.chapterProgressRatio)) * 100);
});

const bufferedPercent = computed(() => (
  Math.round(Math.min(1, Math.max(0, tts.chapterBufferedRatio)) * 100)
));

const sleepBadge = computed(() => {
  if (tts.sleepTimerMode === 'off') return '';
  if (tts.sleepTimerMode === 'chapter') return t('本章');
  const totalSec = Math.max(0, Math.ceil(tts.sleepTimerRemainingMs / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
});

function onScrubStart() {
  scrubTargetIndex.value = tts.segmentIndex;
  scrubbing.value = true;
  ui.pinChrome();
}

function onScrubInput(event: Event) {
  const val = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(val)) return;
  if (!scrubbing.value) {
    scrubbing.value = true;
    ui.pinChrome();
  }
  scrubTargetIndex.value = Math.max(0, Math.min(Math.max(0, tts.segmentsCount - 1), Math.round(val)));
}

function onScrubCommit(event: Event) {
  const val = Number((event.target as HTMLInputElement).value);
  scrubbing.value = false;
  ui.unpinChrome();
  if (Number.isFinite(val) && Math.round(val) !== tts.segmentIndex) {
    void tts.seekToSegment(Math.round(val));
  }
}

function onScrubEnd() {
  if (!scrubbing.value) return;
  scrubbing.value = false;
  ui.unpinChrome();
}

function adjustRate(delta: number) {
  const next = Math.min(TTS_RATE_MAX, Math.max(TTS_RATE_MIN, Math.round((tts.settings.rate + delta) * 10) / 10));
  void tts.updateSettings({ rate: next });
}

function cycleRate() {
  const cur = tts.settings.rate;
  const next = QUICK_RATES.find(r => r > cur + 0.01) ?? QUICK_RATES[0];
  void tts.updateSettings({ rate: next });
}

onBeforeUnmount(() => {
  if (scrubbing.value) {
    scrubbing.value = false;
    ui.unpinChrome();
  }
});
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
  gap: 8px;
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
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent),
    0 10px 24px -10px color-mix(in oklab, var(--md-shadow-color-soft) 36%, transparent);
  transition:
    transform 160ms var(--md-ease-emphasized),
    background-color 160ms var(--md-ease-emphasized);
}

.reader-tts-return-pill:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.reader-tts-bar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: min(100%, 560px);
  padding: 8px 12px 6px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
  border-radius: 22px;
  background: var(--md-surface-container);
  color: var(--md-on-surface);
  box-shadow:
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent),
    0 14px 32px -12px color-mix(in oklab, var(--md-shadow-color-soft) 40%, transparent);
  pointer-events: auto;
}

.reader-tts-progress-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 22px;
  padding-inline: 2px;
}

.reader-tts-counter,
.reader-tts-status-pill {
  flex: none;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.reader-tts-status-pill.is-loading {
  color: var(--md-primary);
}

.reader-tts-scrubber {
  position: relative;
  display: flex;
  flex: 1;
  min-width: 80px;
  height: 22px;
  align-items: center;
}

.reader-tts-track {
  position: relative;
  width: 100%;
  height: 5px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 48%, transparent);
  overflow: visible;
  pointer-events: none;
}

.reader-tts-track-buffered {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: var(--tts-buffered, 0%);
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-primary) 26%, transparent);
  transition: width 220ms var(--md-ease-emphasized);
}

.reader-tts-track-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: var(--tts-progress, 0%);
  border-radius: 999px;
  background: var(--md-primary);
  transition: width 160ms linear;
}

.reader-tts-scrubber.is-dragging .reader-tts-track-fill {
  transition: none;
}

.reader-tts-track-thumb {
  position: absolute;
  top: 50%;
  left: var(--tts-progress, 0%);
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--md-primary);
  transform: translate(-50%, -50%) scale(0.88);
  box-shadow: 0 1px 4px color-mix(in oklab, var(--md-shadow-color-soft) 35%, transparent);
  transition: transform 140ms var(--md-ease-emphasized);
}

.reader-tts-scrubber.is-dragging .reader-tts-track-thumb {
  transform: translate(-50%, -50%) scale(1.18);
}

.reader-tts-range-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}

.reader-tts-controls-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 0;
}

.reader-tts-btn {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  color: var(--md-on-surface);
}

.reader-tts-btn.is-primary {
  width: 38px;
  height: 38px;
  --icon-button-background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.reader-tts-btn.is-active {
  --icon-button-background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.reader-tts-btn:disabled {
  opacity: 0.35;
}

.reader-tts-divider {
  width: 1px;
  height: 18px;
  margin-inline: 4px;
  background: color-mix(in oklab, var(--md-outline-variant) 60%, transparent);
}

.reader-tts-rate-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.reader-tts-rate-step {
  width: 24px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--md-on-surface-variant);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 140ms var(--md-ease-emphasized);
}

.reader-tts-rate-step:disabled {
  opacity: 0.32;
  cursor: default;
}

.reader-tts-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 999px;
  background: var(--md-surface-low);
  color: var(--md-on-surface);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms var(--md-ease-emphasized);
}

.reader-tts-chip.is-voice {
  max-width: 136px;
  margin-inline-end: 2px;
  padding: 0 10px 0 8px;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.reader-tts-voice-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reader-tts-chip.is-sleep {
  margin-inline-start: 4px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-size: 11px;
}

.reader-tts-chip:focus-visible,
.reader-tts-rate-step:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
}

.reader-tts-tabular {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

.tts-bar-pop-enter-active,
.tts-bar-pop-leave-active,
.tts-return-pill-enter-active,
.tts-return-pill-leave-active {
  transition:
    opacity 180ms var(--md-ease-emphasized),
    transform 180ms var(--md-ease-emphasized);
}

.tts-bar-pop-enter-from,
.tts-bar-pop-leave-to,
.tts-return-pill-enter-from,
.tts-return-pill-leave-to {
  opacity: 0;
  transform: translate3d(0, 8px, 0) scale(0.96);
}

@media (hover: hover) and (pointer: fine) {
  .reader-tts-chip:hover,
  .reader-tts-rate-step:hover:not(:disabled) {
    background: var(--md-surface-high);
  }
  .reader-tts-chip.is-voice:hover {
    background: color-mix(in oklab, var(--md-primary-container) 88%, var(--md-on-primary-container));
  }
  .reader-tts-chip.is-sleep:hover {
    background: color-mix(in oklab, var(--md-secondary-container) 88%, var(--md-on-secondary-container));
  }
  .reader-tts-return-pill:hover {
    background: color-mix(in oklab, var(--md-primary-container) 90%, var(--md-on-primary-container));
  }
}

@media (max-width: 899px) {
  .reader-tts-overlay.is-chrome-visible:not(.is-vertical) {
    bottom: calc(64px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
  .reader-tts-bar {
    padding: 7px 10px 5px;
    border-radius: 20px;
  }
  .reader-tts-chip.is-voice {
    max-width: 96px;
  }
  .reader-tts-btn {
    width: 34px;
    height: 34px;
  }
  .reader-tts-btn.is-primary {
    width: 36px;
    height: 36px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .reader-tts-overlay,
  .reader-tts-return-pill,
  .reader-tts-chip,
  .reader-tts-rate-step,
  .reader-tts-track-buffered,
  .reader-tts-track-fill,
  .reader-tts-track-thumb,
  .tts-bar-pop-enter-active,
  .tts-bar-pop-leave-active,
  .tts-return-pill-enter-active,
  .tts-return-pill-leave-active {
    transition: none;
  }
}
</style>
