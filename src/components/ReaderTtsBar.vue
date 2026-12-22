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
          @click="ui.openTts()"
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
      </section>
    </Transition>
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 阅读页听书浮动控制条
   ----------------------------------------------------------------------------
   z-36 高于手势层 z-30 与底栏 z-35；主控制条随阅读工具栏显隐，不常驻遮挡
   正文；手动翻离后单独轻浮「回到朗读位置」胶囊便于一键归位。
   ========================================================================== */

import { computed } from 'vue';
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

const isForCurrentBook = computed(() => (
  tts.isActive && Boolean(reader.currentBook?.id) && tts.bookId === reader.currentBook?.id
));
const isVertical = computed(() => reader.layoutConfig.direction === 'vertical');
const rateLabel = computed(() => tts.settings.rate.toFixed(tts.settings.rate % 1 === 0 ? 1 : 2).replace(/0$/, ''));

const sleepBadge = computed(() => {
  if (tts.sleepTimerMode === 'off') return '';
  if (tts.sleepTimerMode === 'chapter') return t('本章');
  const totalSec = Math.max(0, Math.ceil(tts.sleepTimerRemainingMs / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
});

function adjustRate(delta: number) {
  const next = Math.min(TTS_RATE_MAX, Math.max(TTS_RATE_MIN, Math.round((tts.settings.rate + delta) * 10) / 10));
  void tts.updateSettings({ rate: next });
}

function cycleRate() {
  const cur = tts.settings.rate;
  const next = QUICK_RATES.find(r => r > cur + 0.01) ?? QUICK_RATES[0];
  void tts.updateSettings({ rate: next });
}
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
  display: inline-flex;
  align-items: center;
  gap: 2px;
  max-width: min(100%, 560px);
  min-height: 48px;
  padding: 4px 8px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
  border-radius: 999px;
  background: var(--md-surface-container);
  color: var(--md-on-surface);
  box-shadow:
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent),
    0 14px 32px -12px color-mix(in oklab, var(--md-shadow-color-soft) 40%, transparent);
  pointer-events: auto;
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
    padding: 4px 6px;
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
  .tts-bar-pop-enter-active,
  .tts-bar-pop-leave-active,
  .tts-return-pill-enter-active,
  .tts-return-pill-leave-active {
    transition: none;
  }
}
</style>
