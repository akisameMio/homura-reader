<template>
  <div class="settings-reading-detail">
    <div class="settings-detail-hero reading-hero">
      <div
        class="reading-hero-stage"
        :class="[paperClass, { 'is-vertical': isVerticalPreview, 'is-margin-active': marginPulse }]"
        :data-mode="previewMode"
        :data-black="previewBlack"
        :style="stageStyle"
        aria-hidden="true"
      >
        <template v-if="!isVerticalPreview">
          <span class="reading-margin-guide is-left"></span>
          <span class="reading-margin-guide is-right"></span>
          <div class="reading-hero-page-head">
            <span>{{ t('夏日的序章') }}</span>
            <span class="reading-hero-folio">01</span>
          </div>
        </template>

        <div class="reading-hero-content" :style="contentStyle">
          <p :lang="locale" :style="{ fontFamily: cjkFontStack }">
            {{ t('夜色漫上来，海风把纸页吹得沙沙作响。') }}
          </p>
          <p lang="en" :style="{ fontFamily: mixedFontStack }">
            The tide turns at dusk.
          </p>
        </div>

        <span class="reading-hero-fade"></span>
      </div>

      <div class="reading-hero-copy">
        <span class="reading-hero-badge">{{ t('阅读示意') }}</span>
        <h2>{{ t('找到舒服的阅读节奏') }}</h2>
        <p>{{ t('首次打开作品时，从这里开始。') }}</p>
        <div class="reading-hero-pills">
          <span class="reading-hero-pill is-mono">{{ readerDefaults.fontSize }} px</span>
          <span class="reading-hero-pill is-mono">{{ lineHeightRatio }}×</span>
          <span class="reading-hero-pill">{{ isVerticalPreview ? t('竖排') : marginLabel }}</span>
          <span class="reading-hero-pill is-font">{{ fontSummary }}</span>
        </div>
      </div>
    </div>

    <section class="settings-detail-group" aria-labelledby="settings-text-heading">
      <h2 id="settings-text-heading">
        <MdIcon name="text_fields" :size="16" class="settings-group-icon" />
        {{ t('文字排版') }}
        <MdInfoHint :label="t('文字排版')">{{ t('每本书已有的阅读位置与排版记忆会继续保留。') }}</MdInfoHint>
      </h2>
      <div class="reading-typography-grid">
        <SettingsSliderCard
          glyph="Aa"
          :title="t('默认字号')"
          :value-text="`${readerDefaults.fontSize} px`"
          :model-value="readerDefaults.fontSize"
          :min="14"
          :max="28"
          :step="2"
          :decrease-label="t('减小字号')"
          :increase-label="t('增大字号')"
          :decrease-disabled="readerDefaults.fontSize <= 14"
          :increase-disabled="readerDefaults.fontSize >= 28"
          @update:model-value="setFontSize"
          @step="delta => changeDefaultFont(delta * 2)"
        />
        <div class="settings-list">
          <button
            type="button"
            class="settings-list-row settings-font-entry-row"
            aria-haspopup="dialog"
            aria-controls="settings-font-picker"
            @click="emit('open-font-picker')"
          >
            <span class="settings-value-copy">
              <b>{{ t('字体') }}</b>
            </span>
            <span class="settings-font-entry-value">
              <span class="settings-font-entry-name">{{ fontDisplayName }}</span>
              <template v-if="latinFontDisplayName">
                <span aria-hidden="true">·</span>
                <span class="settings-font-entry-name">{{ latinFontDisplayName }}</span>
              </template>
              <MdIcon name="chevron_right" :size="18" />
            </span>
          </button>
          <SettingsSelectRow
            :label="t('行距')"
            :model-value="readerDefaults.lineHeight"
            :options="lineHeightOptions"
            @update:model-value="value => settings.setReaderDefault('lineHeight', String(value))"
          />
          <SettingsSelectRow
            :label="t('页边距')"
            :model-value="readerDefaults.pageMargin"
            :options="pageMarginOptions"
            @update:model-value="value => settings.setReaderDefault('pageMargin', String(value))"
          />
        </div>
      </div>
    </section>

    <section class="settings-detail-group" aria-labelledby="settings-layout-heading">
      <h2 id="settings-layout-heading">
        <MdIcon name="auto_stories" :size="16" class="settings-group-icon" />
        {{ t('翻页与布局') }}
        <MdInfoHint v-if="isScrollDefault" :label="t('翻页与布局')">{{ t('条漫模式沿用上次的分页方向与跨页布局，切回分页后生效。') }}</MdInfoHint>
      </h2>
      <div class="reading-transition-card">
        <div class="reading-transition-stage">
          <TransitionModePreview
            :mode="settings.transitionStyle"
            :scroll-fit="readerDefaults.webtoonFit"
          />
        </div>
        <div class="reading-transition-body">
          <div class="reading-transition-head">
            <span>{{ t('翻页方式') }}</span>
            <span class="reading-transition-current">{{ t(currentTransitionLabel) }}</span>
          </div>
          <MdSegmentedControl
            :model-value="settings.transitionStyle"
            :options="transitionOptions"
            :aria-label="t('翻页方式')"
            @update:model-value="settings.setTransitionStyle"
          />
        </div>
      </div>
      <div class="settings-list">
        <SettingsSelectRow
          :label="t('阅读方向')"
          :model-value="defaultReadingDirection"
          :options="directionOptions"
          :disabled="isScrollDefault"
          @update:model-value="settings.setDefaultReadingDirection"
        />
        <SettingsSelectRow
          :label="t('跨页布局')"
          :model-value="readerDefaults.spread"
          :options="spreadOptions"
          :disabled="isScrollDefault"
          @update:model-value="value => settings.setReaderDefault('spread', Number(value))"
        />
        <MdSwitch
          class="settings-list-row"
          :model-value="readerDefaults.verticalText"
          @update:model-value="value => settings.setReaderDefault('verticalText', value)"
        >
          <span class="settings-value-copy">
            <b>{{ t('竖排文字') }}</b>
          </span>
        </MdSwitch>
        <MdSwitch
          class="settings-list-row"
          :model-value="readerDefaults.verticalAutoRtl"
          @update:model-value="value => settings.setReaderDefault('verticalAutoRtl', value)"
        >
          <span class="settings-value-copy">
            <b>{{ t('竖排联动从右到左翻页') }}</b>
          </span>
        </MdSwitch>
        <MdSwitch
          class="settings-list-row"
          :model-value="readerDefaults.followBookLayout"
          @update:model-value="value => settings.setReaderDefault('followBookLayout', value)"
        >
          <span class="settings-value-copy">
            <b>{{ t('跟随原书排版') }}</b>
          </span>
        </MdSwitch>
        <MdSwitch
          v-if="isAndroid"
          class="settings-list-row"
          :model-value="settings.volumeKeysTurnPage"
          @update:model-value="settings.setVolumeKeysTurnPage"
        >
          <span class="settings-value-copy">
            <b>{{ t('用音量键翻页') }}</b>
          </span>
        </MdSwitch>
      </div>
    </section>

    <button type="button" class="settings-text-button settings-tts-reset" @click="settings.resetReaderDefaults()">
      {{ t('恢复阅读默认值') }}
    </button>
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 阅读默认值二级页主体
   ----------------------------------------------------------------------------
   采用宽屏左右结构实时预览 Hero、文字排版双列等高卡片与左右分栏翻页动效卡，
   消除窄抽屉组件硬拉全宽导致的扁平感，同时保持阅读页抽屉实现独立不变。
   ========================================================================== */

import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useSettingsStore } from '../stores/settings.ts';
import { TRANSITION_OPTIONS, useThemeStore } from '../stores/theme.ts';
import { isAndroid } from '../services/platform.ts';
import {
  READER_LINE_HEIGHT_OPTIONS,
  READER_MARGIN_OPTIONS,
  extractInstalledFontName,
  resolveFontLabel,
  resolveFontStack,
  resolveLineHeight
} from '../services/readerLayout.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdIcon from './MdIcon.vue';
import MdInfoHint from './MdInfoHint.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdSwitch from './MdSwitch.vue';
import SettingsSelectRow from './SettingsSelectRow.vue';
import SettingsSliderCard from './SettingsSliderCard.vue';
import TransitionModePreview from './TransitionModePreview.vue';

const emit = defineEmits<{
  'open-font-picker': [];
}>();

const { t, locale } = useI18n();
const settings = useSettingsStore();
const theme = useThemeStore();
const readerDefaults = settings.readerDefaults;

const isScrollDefault = computed(() => readerDefaults.direction === 'vertical');
const isVerticalPreview = computed(() => !isScrollDefault.value && readerDefaults.verticalText);
const defaultReadingDirection = computed(() => readerDefaults.directionByBook ? 'auto' : readerDefaults.pagedDirection);

const transitionOptions = TRANSITION_OPTIONS;
const currentTransitionLabel = computed(() => {
  const matched = TRANSITION_OPTIONS.find(option => option.value === settings.transitionStyle);
  return matched ? matched.label : '滑动';
});
const directionOptions = [
  { value: 'auto', label: '按书籍类型', icon: 'auto_stories' },
  { value: 'ltr', label: '从左到右', icon: 'chevron_right' },
  { value: 'rtl', label: '从右到左', icon: 'chevron_left' }
];
const spreadOptions = [
  { value: 1, label: '单页', icon: 'article' },
  { value: 2, label: '双页', icon: 'auto_stories' }
];
const lineHeightOptions = READER_LINE_HEIGHT_OPTIONS.map(option => ({ value: option.value, label: option.label }));
const pageMarginOptions = READER_MARGIN_OPTIONS.map(option => ({ value: option.value, label: option.label }));

const fontDisplayName = computed(() => {
  const info = resolveFontLabel(readerDefaults.fontFamily);
  return info.translate ? t(info.text) : info.text;
});
const latinFontDisplayName = computed(() => extractInstalledFontName(readerDefaults.latinFontFamily));
const fontSummary = computed(() =>
  latinFontDisplayName.value
    ? `${fontDisplayName.value} · ${latinFontDisplayName.value}`
    : fontDisplayName.value
);

const cjkFontStack = computed(() => resolveFontStack(readerDefaults.fontFamily));
const mixedFontStack = computed(() => resolveFontStack(readerDefaults.fontFamily, readerDefaults.latinFontFamily));
const lineHeightRatio = computed(() => resolveLineHeight(readerDefaults.lineHeight));
const marginLabel = computed(() => {
  const matched = READER_MARGIN_OPTIONS.find(option => option.value === readerDefaults.pageMargin);
  return matched ? t(matched.label) : t('标准');
});

const paperClass = computed(() => {
  if (theme.readerSurfaceMode === 'parchment') return 'is-paper-parchment';
  if (theme.readerSurfaceMode === 'green') return 'is-paper-green';
  if (theme.readerSurfaceMode === 'blue') return 'is-paper-blue';
  return 'is-paper-settings';
});

const previewMode = computed(() => (
  theme.readerSurfaceMode === 'settings' ? theme.effectiveSurfaceMode : 'light'
));

const previewBlack = computed(() => (
  theme.readerSurfaceMode === 'settings' && theme.effectiveSurfaceMode === 'dark' && theme.pureBlackMode
    ? 'pure'
    : undefined
));

const previewMarginPx = computed(() => (
  readerDefaults.pageMargin === 'narrow' ? '16px' : readerDefaults.pageMargin === 'wide' ? '38px' : '26px'
));

const stageStyle = computed(() => ({
  '--preview-margin-x': previewMarginPx.value
}));

const contentStyle = computed(() => ({
  fontSize: `${readerDefaults.fontSize}px`,
  lineHeight: String(lineHeightRatio.value)
}));

const marginPulse = ref(false);
let marginPulseTimer: ReturnType<typeof setTimeout> | null = null;

watch(() => readerDefaults.pageMargin, (next, prev) => {
  if (!prev || next === prev || isVerticalPreview.value) return;
  marginPulse.value = true;
  if (marginPulseTimer) clearTimeout(marginPulseTimer);
  marginPulseTimer = setTimeout(() => {
    marginPulse.value = false;
    marginPulseTimer = null;
  }, 750);
});

onBeforeUnmount(() => {
  if (marginPulseTimer) {
    clearTimeout(marginPulseTimer);
    marginPulseTimer = null;
  }
});

function setFontSize(value: number | string) {
  settings.setReaderDefault('fontSize', Number(value));
}

function changeDefaultFont(delta: number) {
  settings.setReaderDefault('fontSize', readerDefaults.fontSize + delta);
}
</script>

<style scoped>
.settings-reading-detail {
  min-width: 0;
}

.reading-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(240px, 0.75fr);
  gap: 36px;
  align-items: center;
  min-height: 248px;
  padding: 24px 28px;
  margin-bottom: var(--settings-detail-group-gap, 22px);
  border-radius: var(--settings-detail-hero-radius, 24px);
  background: var(--md-surface);
  color: var(--md-on-surface);
}

.reading-hero-stage {
  --preview-paper: var(--md-surface-low);
  --preview-ink: var(--md-on-surface);
  --preview-rule: color-mix(in oklab, var(--md-outline-variant) 68%, transparent);
  --preview-guide: color-mix(in oklab, var(--md-outline) 32%, transparent);
  position: relative;
  display: flex;
  flex-direction: column;
  height: 196px;
  overflow: hidden;
  border: 1px solid var(--preview-rule);
  border-radius: 16px;
  background: var(--preview-paper);
  color: var(--preview-ink);
  box-shadow: 0 12px 26px -22px color-mix(in oklab, var(--md-shadow-color-soft) 45%, transparent);
  transition:
    background-color 220ms ease,
    color 220ms ease,
    border-color 220ms ease;
}

.reading-hero-stage.is-paper-settings[data-mode="dark"][data-black="pure"] {
  --preview-paper: var(--md-canvas-black);
}

.reading-hero-stage.is-paper-parchment {
  --preview-paper: var(--md-parchment-paper);
  --preview-ink: var(--md-parchment-ink);
  --preview-rule: color-mix(in oklab, var(--md-parchment-rule) 78%, transparent);
  --preview-guide: color-mix(in oklab, var(--md-parchment-ink-soft) 36%, transparent);
}

.reading-hero-stage.is-paper-green {
  --preview-paper: var(--md-reader-green-paper);
  --preview-ink: var(--md-reader-green-ink);
  --preview-rule: color-mix(in oklab, var(--md-reader-green-rule) 78%, transparent);
  --preview-guide: color-mix(in oklab, var(--md-reader-green-ink-soft) 36%, transparent);
}

.reading-hero-stage.is-paper-blue {
  --preview-paper: var(--md-reader-blue-paper);
  --preview-ink: var(--md-reader-blue-ink);
  --preview-rule: color-mix(in oklab, var(--md-reader-blue-rule) 78%, transparent);
  --preview-guide: color-mix(in oklab, var(--md-reader-blue-ink-soft) 36%, transparent);
}

.reading-margin-guide {
  position: absolute;
  top: 0;
  bottom: 0;
  width: var(--preview-margin-x);
  pointer-events: none;
  background: transparent;
  transition:
    width 220ms var(--md-ease-emphasized),
    background-color 240ms ease;
}

.reading-margin-guide::after {
  position: absolute;
  top: 10px;
  bottom: 10px;
  width: 0;
  border-left: 1px dashed var(--preview-guide);
  opacity: 0.42;
  content: '';
  transition: opacity 220ms ease, border-color 220ms ease;
}

.reading-margin-guide.is-left {
  left: 0;
}

.reading-margin-guide.is-left::after {
  right: 0;
}

.reading-margin-guide.is-right {
  right: 0;
}

.reading-margin-guide.is-right::after {
  left: 0;
}

.reading-hero-stage.is-margin-active .reading-margin-guide {
  background: color-mix(in oklab, var(--md-primary) 7%, transparent);
}

.reading-hero-stage.is-margin-active .reading-margin-guide::after {
  border-color: var(--md-primary);
  opacity: 0.78;
}

.reading-hero-page-head {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px var(--preview-margin-x) 8px;
  border-bottom: 1px solid color-mix(in oklab, var(--preview-guide) 42%, transparent);
  font-size: 10.5px;
  font-weight: 500;
  opacity: 0.62;
  transition: padding-inline 220ms var(--md-ease-emphasized);
}

.reading-hero-folio {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

.reading-hero-content {
  position: relative;
  flex: 1;
  min-height: 0;
  padding: 14px var(--preview-margin-x) 20px;
  overflow: hidden;
  transition: padding-inline 220ms var(--md-ease-emphasized);
}

.reading-hero-content p {
  margin: 0;
  letter-spacing: 0.01em;
  overflow-wrap: anywhere;
}

.reading-hero-content p + p {
  margin-top: 0.46em;
}

.reading-hero-stage.is-vertical .reading-hero-content {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  writing-mode: vertical-rl;
  text-orientation: mixed;
  padding: 16px 20px;
}

.reading-hero-stage.is-vertical .reading-hero-content p + p {
  margin-top: 0;
  margin-inline-start: 0.55em;
}

.reading-hero-fade {
  position: absolute;
  inset: auto 0 0;
  height: 30px;
  pointer-events: none;
  background: linear-gradient(to bottom, transparent, var(--preview-paper) 92%);
}

.reading-hero-stage.is-vertical .reading-hero-fade {
  inset: 0 auto 0 0;
  width: 30px;
  height: auto;
  background: linear-gradient(to left, transparent, var(--preview-paper) 92%);
}

.reading-hero-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}

.reading-hero-badge {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 11px;
  border-radius: 999px;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 11px;
  font-weight: 600;
}

.reading-hero-copy h2 {
  margin: 14px 0 6px;
  font-size: 22px;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.25;
}

.reading-hero-copy p {
  margin: 0;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.6;
}

.reading-hero-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 14px;
  max-width: 100%;
}

.reading-hero-pill {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}

.reading-hero-pill.is-mono {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

.reading-hero-pill.is-font {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-detail-group {
  margin-bottom: var(--settings-detail-group-gap, 22px);
}

.settings-detail-group > :is(.settings-list, .settings-slider-card, .reading-transition-card) + :is(.settings-list, .settings-slider-card) {
  margin-top: var(--settings-detail-stack-gap, 12px);
}

.settings-detail-group > h2 {
  display: flex;
  align-items: center;
  gap: 3px;
  margin: 0 16px 10px;
  color: var(--md-on-surface-variant);
  font-size: var(--settings-detail-section-title-size, 12px);
  font-weight: 600;
}

.settings-group-icon {
  margin-inline-end: 3px;
  color: var(--md-on-surface-variant);
}

.reading-typography-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;
}

.reading-typography-grid :deep(.settings-slider-card) {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 100%;
}

.settings-list {
  min-width: 0;
  border-radius: var(--settings-detail-card-radius, 20px);
  overflow: hidden;
  background: var(--md-surface);
}

.settings-list > :not(:first-child) {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

.settings-list-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: var(--settings-detail-row-min-height, 56px);
  padding: var(--settings-detail-row-padding-y, 12px) var(--settings-detail-row-padding-x, 18px);
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  text-align: left;
}

button.settings-list-row {
  cursor: pointer;
}

.settings-list-row .settings-value-copy {
  flex: 1;
  min-width: 0;
}

.settings-list-row .settings-value-copy b {
  font-size: var(--settings-detail-row-title-size, 13px);
  font-weight: 500;
}

.settings-font-entry-row {
  justify-content: space-between;
}

.settings-font-entry-row:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -4px;
}

.settings-font-entry-value {
  display: inline-flex;
  min-width: 0;
  max-width: 60%;
  align-items: center;
  gap: 4px;
  color: var(--md-on-surface-variant);
  font-size: 12px;
}

.settings-font-entry-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-font-entry-value > .md3-icon {
  flex: none;
  color: var(--md-on-surface-variant);
}

.reading-transition-card {
  display: grid;
  grid-template-columns: 316px minmax(0, 1fr);
  gap: 24px;
  align-items: center;
  padding: 18px 20px;
  overflow: hidden;
  border-radius: var(--settings-detail-card-radius, 20px);
  background: var(--md-surface);
  color: var(--md-on-surface);
}

.reading-transition-stage {
  min-width: 0;
}

.reading-transition-stage :deep(.transition-preview) {
  padding: 0;
}

.reading-transition-stage :deep(.transition-viewport) {
  height: 152px;
  border-radius: 16px;
}

.reading-transition-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.reading-transition-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  font-weight: 600;
}

.reading-transition-current {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 600;
}

@media (hover: hover) and (pointer: fine) {
  button.settings-list-row:not([role="switch"]):hover {
    background: color-mix(in oklab, var(--md-primary) 4%, transparent);
  }
}

@media (max-width: 899px) {
  .reading-hero {
    grid-template-columns: minmax(0, 1fr);
    gap: 18px;
    min-height: 0;
    padding: 18px;
    border-radius: 20px;
  }

  .reading-hero-stage {
    height: 160px;
    border-radius: 14px;
  }

  .reading-hero-copy h2 {
    margin-top: 12px;
    font-size: 20px;
  }

  .reading-hero-pills {
    margin-top: 12px;
  }

  .reading-typography-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--settings-detail-stack-gap, 12px);
  }

  .reading-transition-card {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
    padding: 14px;
  }

  .reading-transition-stage :deep(.transition-viewport) {
    height: 132px;
    border-radius: 14px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .reading-hero-stage,
  .reading-margin-guide,
  .reading-margin-guide::after,
  .reading-hero-page-head,
  .reading-hero-content {
    transition: none;
  }
}
</style>
