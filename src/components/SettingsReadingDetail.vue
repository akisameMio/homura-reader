<template>
  <div class="settings-reading-detail">
    <Transition name="reading-tab-fade" mode="out-in">
      <div v-if="activeTab === 'typography'" key="typography" class="reading-tab-panel" role="tabpanel" aria-labelledby="settings-reading-tab-typography">
        <div class="reading-typography-hero">
          <TypographyPreviewCard
            :font-size="readerDefaults.fontSize"
            :font-family="readerDefaults.fontFamily"
            :latin-font-family="readerDefaults.latinFontFamily"
            :line-height="readerDefaults.lineHeight"
            :page-margin="readerDefaults.pageMargin"
            :vertical-text="!isScrollDefault && readerDefaults.verticalText"
            :font-summary="fontSummary"
          />
        </div>

        <section class="settings-detail-group" aria-labelledby="settings-text-heading">
          <h2 id="settings-text-heading">
            <MdIcon name="text_fields" :size="16" class="settings-group-icon" />
            {{ t('文字排版') }}
            <MdInfoHint :label="t('文字排版')">{{ t('每本书已有的阅读位置与排版记忆会继续保留。') }}</MdInfoHint>
          </h2>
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
              <span class="settings-font-entry-value" :title="fontSummary">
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
        </section>

        <section class="settings-detail-group" aria-labelledby="settings-layout-heading">
          <h2 id="settings-layout-heading">
            <MdIcon name="auto_stories" :size="16" class="settings-group-icon" />
            {{ t('翻页与布局') }}
            <MdInfoHint v-if="isScrollDefault" :label="t('翻页与布局')">{{ t('条漫模式沿用上次的分页方向与跨页布局，切回分页后生效。') }}</MdInfoHint>
          </h2>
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
              v-if="readerDefaults.spread === 2 && !isScrollDefault"
              class="settings-list-row"
              :model-value="readerDefaults.coverOffset"
              :title="t('让后续跨页大图保持对齐')"
              @update:model-value="value => settings.setReaderDefault('coverOffset', value)"
            >
              <span class="settings-value-copy">
                <b>{{ t('首页单排') }}</b>
              </span>
            </MdSwitch>
            <MdSwitch
              class="settings-list-row"
              :model-value="readerDefaults.verticalText"
              :title="t('文字从上往下，各列从右往左排列，仅作用于小说分页阅读')"
              @update:model-value="value => settings.setReaderDefault('verticalText', value)"
            >
              <span class="settings-value-copy">
                <b>{{ t('竖排文字') }}</b>
              </span>
            </MdSwitch>
            <MdSwitch
              class="settings-list-row"
              :model-value="readerDefaults.verticalAutoRtl"
              :title="t('切换为竖排时自动设为从右到左，切回横排时还原为从左到右')"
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
          </div>
        </section>

        <section class="settings-detail-group" aria-labelledby="settings-scroll-controls-heading">
          <h2 id="settings-scroll-controls-heading">
            <MdIcon name="tune" :size="16" class="settings-group-icon" />
            {{ t('条漫与控制') }}
            <MdInfoHint :label="t('条漫与控制')">{{ t('仅在条漫模式下生效。') }}</MdInfoHint>
          </h2>
          <div class="settings-list">
            <SettingsSelectRow
              :label="t('滚动尺寸')"
              :model-value="readerDefaults.webtoonFit"
              :options="webtoonFitOptions"
              @update:model-value="value => settings.setReaderDefault('webtoonFit', String(value))"
            />
            <MdSwitch
              v-if="isAndroid"
              class="settings-list-row"
              :model-value="settings.volumeKeysTurnPage"
              :title="t('音量加键上一页、音量减键下一页')"
              @update:model-value="settings.setVolumeKeysTurnPage"
            >
              <span class="settings-value-copy">
                <b>{{ t('用音量键翻页') }}</b>
              </span>
            </MdSwitch>
          </div>
        </section>

        <button type="button" class="settings-text-button" @click="settings.resetTypographyDefaults()">
          {{ t('恢复排版默认') }}
        </button>
      </div>

      <div v-else-if="activeTab === 'appearance'" key="appearance" class="reading-tab-panel" role="tabpanel" aria-labelledby="settings-reading-tab-appearance">
        <section class="settings-detail-group" aria-labelledby="settings-reader-paper-heading">
          <h2 id="settings-reader-paper-heading">
            <MdIcon name="light_mode" :size="16" class="settings-group-icon" />
            {{ t('阅读纸面') }}
            <MdInfoHint :label="t('阅读纸面')">{{ t('只调整阅读纸面，应用外观仍沿用全局设置。') }}</MdInfoHint>
          </h2>
          <SurfaceModePreview surface="reader" cards />
        </section>

        <section class="settings-detail-group" aria-labelledby="settings-reader-bg-heading">
          <h2 id="settings-reader-bg-heading">
            <MdIcon name="wallpaper" :size="16" class="settings-group-icon" />
            {{ t('阅读背景') }}
            <MdInfoHint :label="t('阅读背景')">{{ t('更改即时应用到所有阅读页。') }}</MdInfoHint>
          </h2>
          <BackgroundSettings locked-target="reader" />
        </section>

        <section class="settings-detail-group" aria-labelledby="settings-transition-heading">
          <h2 id="settings-transition-heading">
            <MdIcon name="auto_stories" :size="16" class="settings-group-icon" />
            {{ t('翻页方式') }}
          </h2>
          <div class="reading-transition-card">
            <TransitionModePreview
              :mode="settings.transitionStyle"
              :scroll-fit="readerDefaults.webtoonFit"
            />
            <div class="reading-transition-control">
              <MdSegmentedControl
                :model-value="settings.transitionStyle"
                :options="transitionOptions"
                :aria-label="t('翻页方式')"
                @update:model-value="settings.setTransitionStyle"
              />
            </div>
          </div>
        </section>

        <section
          v-if="IMAGE_ENHANCE_ENABLED && imageEnhanceOptions.length > 1"
          class="settings-detail-group"
          aria-labelledby="settings-enhance-heading"
        >
          <h2 id="settings-enhance-heading">
            <MdIcon name="tune" :size="16" class="settings-group-icon" />
            {{ t('画质增强') }}
          </h2>
          <div class="reading-enhance-card">
            <MdSegmentedControl
              :model-value="selectedImageEnhance"
              :options="imageEnhanceOptions"
              :aria-label="t('画质增强')"
              @update:model-value="value => settings.setReaderDefault('imageEnhance', String(value))"
            />
          </div>
        </section>

        <button type="button" class="settings-text-button" @click="settings.resetReadingAppearanceDefaults()">
          {{ t('恢复外观默认') }}
        </button>
      </div>

      <div v-else key="tts" class="reading-tab-panel" role="tabpanel" aria-labelledby="settings-reading-tab-tts">
        <div class="settings-detail-hero reading-tts-hero">
          <div class="reading-tts-hero-main">
            <span class="reading-tts-hero-icon" aria-hidden="true">
              <MdIcon name="headphones" :size="22" />
            </span>
            <div class="reading-tts-hero-copy">
              <h2>{{ ttsEngineLabel }}</h2>
              <p v-if="ttsVoiceSummary">{{ ttsVoiceSummary }}</p>
              <div class="reading-tts-hero-pills">
                <span class="reading-tts-pill">{{ formatFactor(tts.settings.rate) }}×</span>
                <span class="reading-tts-pill">{{ formatFactor(tts.settings.pitch) }}×</span>
                <span class="reading-tts-pill">{{ Math.round(tts.settings.volume * 100) }}%</span>
              </div>
            </div>
          </div>
          <div class="reading-tts-hero-actions">
            <button
              type="button"
              class="md-filled-button reading-tts-preview-btn"
              :disabled="ttsPreviewBusy"
              @click="runHeroPreview"
            >
              <MdIcon name="volume_up" :size="18" />
              <span>{{ t('试听') }}</span>
            </button>
          </div>
          <p v-if="ttsPreviewError" class="reading-tts-hero-error" role="alert">{{ ttsPreviewError }}</p>
        </div>

        <div class="reading-tts-body">
          <TtsSettingsContent settings-only />
        </div>

        <button type="button" class="settings-text-button reading-tts-reset" @click="tts.resetSettings()">
          {{ t('恢复听书默认') }}
        </button>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 阅读默认值二级页主体
   ----------------------------------------------------------------------------
   承载「排版 / 外观 / 听书」三个板块内容，复用 TypographyPreviewCard、
   SurfaceModePreview、BackgroundSettings、TransitionModePreview 与
   TtsSettingsContent，保持与阅读器抽屉同源且互不干扰。
   ========================================================================== */

import { computed, ref } from 'vue';
import { useSettingsStore } from '../stores/settings.ts';
import { useTtsStore } from '../stores/tts.ts';
import { TRANSITION_OPTIONS } from '../stores/theme.ts';
import { WEBTOON_FIT_LABELS } from '../stores/reader.ts';
import { isAndroid } from '../services/platform.ts';
import {
  READER_LINE_HEIGHT_OPTIONS,
  READER_MARGIN_OPTIONS,
  extractInstalledFontName,
  resolveFontLabel
} from '../services/readerLayout.ts';
import type { ImageEnhanceMode } from '../services/anime4kShaders.ts';
import { IMAGE_ENHANCE_ENABLED, probeImageEnhanceSupport } from '../services/imageUpscaler.ts';
import { formatTtsError } from '../services/ttsEngines.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdIcon from './MdIcon.vue';
import MdInfoHint from './MdInfoHint.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdSwitch from './MdSwitch.vue';
import SettingsSelectRow from './SettingsSelectRow.vue';
import SettingsSliderCard from './SettingsSliderCard.vue';
import TypographyPreviewCard from './TypographyPreviewCard.vue';
import SurfaceModePreview from './SurfaceModePreview.vue';
import BackgroundSettings from './BackgroundSettings.vue';
import TransitionModePreview from './TransitionModePreview.vue';
import TtsSettingsContent from './TtsSettingsContent.vue';

export type ReadingDefaultsTab = 'typography' | 'appearance' | 'tts';

defineProps<{
  activeTab: ReadingDefaultsTab;
}>();

const emit = defineEmits<{
  'open-font-picker': [];
}>();

const { t } = useI18n();
const settings = useSettingsStore();
const tts = useTtsStore();
const readerDefaults = settings.readerDefaults;

const isScrollDefault = computed(() => readerDefaults.direction === 'vertical');
const defaultReadingDirection = computed(() => readerDefaults.directionByBook ? 'auto' : readerDefaults.pagedDirection);

const transitionOptions = TRANSITION_OPTIONS;
const directionOptions = [
  { value: 'auto', label: '按书籍类型', icon: 'auto_stories' },
  { value: 'ltr', label: '从左到右', title: '普通排版', icon: 'chevron_right' },
  { value: 'rtl', label: '从右到左', title: '日漫', icon: 'chevron_left' }
];
const spreadOptions = [
  { value: 1, label: '单页', icon: 'article' },
  { value: 2, label: '双页', icon: 'auto_stories' }
];
const lineHeightOptions = READER_LINE_HEIGHT_OPTIONS.map(option => ({ value: option.value, label: option.label }));
const pageMarginOptions = READER_MARGIN_OPTIONS.map(option => ({ value: option.value, label: option.label }));
const webtoonFitOptions = [
  { value: 'screen', label: WEBTOON_FIT_LABELS.screen },
  { value: 'medium', label: WEBTOON_FIT_LABELS.medium },
  { value: 'wide', label: WEBTOON_FIT_LABELS.wide }
];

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

function setFontSize(value: number | string) {
  settings.setReaderDefault('fontSize', Number(value));
}

function changeDefaultFont(delta: number) {
  settings.setReaderDefault('fontSize', readerDefaults.fontSize + delta);
}

const enhanceSupport = IMAGE_ENHANCE_ENABLED
  ? probeImageEnhanceSupport()
  : { webgl2: false, anime4k: false, maxTextureSize: 0 };
const imageEnhanceOptions = computed(() => {
  const options: Array<{ value: ImageEnhanceMode; label: string }> = [
    { value: 'off', label: '关闭' }
  ];
  if (enhanceSupport.webgl2) {
    options.push({ value: 'cas', label: '锐化' });
  }
  if (enhanceSupport.anime4k) {
    options.push({ value: 'anime4k', label: 'Anime4K' });
  }
  return options;
});
const selectedImageEnhance = computed(() => {
  const current = readerDefaults.imageEnhance;
  if (imageEnhanceOptions.value.some(opt => opt.value === current)) return current;
  return current === 'anime4k' && enhanceSupport.webgl2 ? 'cas' : 'off';
});

const ttsPreviewBusy = ref(false);
const ttsPreviewError = ref('');

const ttsEngineLabel = computed(() =>
  tts.settings.engine === 'http' ? t('自定义 HTTP') : t('系统离线')
);

const ttsVoiceSummary = computed(() => {
  if (tts.settings.engine === 'http') {
    return tts.activePreset?.name || tts.activePreset?.baseUrl || '';
  }
  const matched = tts.voices.find(v => v.id === tts.settings.voiceId) ?? tts.voices[0];
  if (!matched) return '';
  return matched.lang ? `${matched.name} (${matched.lang})` : matched.name;
});

function formatFactor(val: number): string {
  return Number(val || 1).toFixed(1);
}

async function runHeroPreview() {
  if (ttsPreviewBusy.value) return;
  ttsPreviewBusy.value = true;
  ttsPreviewError.value = '';
  try {
    await tts.previewVoice();
  } catch (err) {
    ttsPreviewError.value = formatTtsError(err);
  } finally {
    ttsPreviewBusy.value = false;
  }
}
</script>

<style scoped>
.settings-reading-detail {
  min-width: 0;
}

.reading-tab-panel {
  min-width: 0;
}

.reading-tab-fade-enter-active,
.reading-tab-fade-leave-active {
  transition: opacity 160ms var(--md-ease-emphasized), transform 180ms var(--md-ease-emphasized);
}

.reading-tab-fade-enter-from {
  opacity: 0;
  transform: translateY(6px);
}

.reading-tab-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

.reading-typography-hero {
  margin-bottom: var(--settings-detail-group-gap, 22px);
}

.reading-typography-hero :deep(.typography-preview-card) {
  padding: 16px 18px 18px;
  border-radius: var(--settings-detail-hero-radius, 24px);
  background: var(--md-surface);
  color: var(--md-on-surface);
}

.reading-typography-hero :deep(.typography-preview-stage) {
  height: 152px;
  border-radius: 16px;
}

.settings-detail-group {
  margin-bottom: var(--settings-detail-group-gap, 22px);
}

.settings-detail-group > :is(.settings-list, .settings-slider-card) + :is(.settings-list, .settings-slider-card) {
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

.reading-transition-card,
.reading-enhance-card {
  overflow: hidden;
  border-radius: var(--settings-detail-card-radius, 20px);
  background: var(--md-surface);
  color: var(--md-on-surface);
}

.reading-transition-control {
  padding: 12px 16px 16px;
}

.reading-enhance-card {
  padding: 14px 16px;
}

.reading-tts-hero {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px 20px;
  min-width: 0;
  padding: var(--settings-detail-hero-padding, 24px);
  margin-bottom: var(--settings-detail-group-gap, 22px);
  border-radius: var(--settings-detail-hero-radius, 24px);
  background: var(--md-surface);
  color: var(--md-on-surface);
}

.reading-tts-hero-main {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
  flex: 1 1 260px;
}

.reading-tts-hero-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 44px;
  height: 44px;
  border-radius: 14px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.reading-tts-hero-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.reading-tts-hero-copy h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 650;
  line-height: 1.25;
}

.reading-tts-hero-copy p {
  margin: 0;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reading-tts-hero-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}

.reading-tts-pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 600;
}

.reading-tts-hero-actions {
  flex: none;
}

.reading-tts-preview-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 40px;
  padding: 0 18px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
}

.reading-tts-hero-error {
  flex: 1 0 100%;
  margin: 0;
  padding: 8px 12px;
  border-radius: 12px;
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.reading-tts-body {
  margin-bottom: var(--settings-detail-group-gap, 22px);
}

.reading-tts-reset {
  margin-top: 0;
}

@media (hover: hover) and (pointer: fine) {
  button.settings-list-row:not([role="switch"]):hover {
    background: color-mix(in oklab, var(--md-primary) 4%, transparent);
  }
}

@media (max-width: 899px) {
  .reading-typography-hero :deep(.typography-preview-card) {
    padding: 14px;
    border-radius: 20px;
  }

  .reading-tts-hero {
    padding: 18px;
    border-radius: 20px;
  }

  .reading-tts-hero-actions {
    width: 100%;
  }

  .reading-tts-preview-btn {
    width: 100%;
    justify-content: center;
  }

  .reading-transition-control {
    padding: 10px 12px 14px;
  }

  .reading-enhance-card {
    padding: 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .reading-tab-fade-enter-active,
  .reading-tab-fade-leave-active {
    transition: none;
  }
}
</style>
