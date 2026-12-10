<template>
  <MobileBottomSheet
    ref="sheet"
    reader
    tall
    inline-tabs
    :open="settingsOpen"
    panel-id="reader-settings-drawer"
    title-id="reader-settings-title"
    :title="t('阅读设置')"
    :close-label="t('关闭阅读设置')"
    body-class="reader-settings-panels"
    :scroll-target="activeScrollPanel"
    @close="ui.closeSettings()"
    @cancel="ui.closeSettings()"
    @opened="restoreFontEntry"
  >
    <template #status>
      <MdSegmentedControl
        class="reader-drawer-tabs"
        data-sheet-no-drag
        :model-value="activeTab"
        :options="tabs"
        tab-id-prefix="reader-settings"
        aria-label="阅读设置分类"
        @update:model-value="selectTab"
      />
    </template>

    <div
      id="reader-settings-panel-layout"
      ref="layoutPanel"
      class="md-drawer-body reader-settings-scroll"
      :class="{ 'is-active': activeTab === 'layout' }"
      :inert="activeTab !== 'layout'"
      role="tabpanel"
      aria-labelledby="reader-settings-tab-layout"
    >
      <!-- 预览随设置一起滚动，给实际控件留足空间。 -->
      <template v-if="!isManga">
        <section class="reader-settings-card reader-settings-preview" :style="{ paddingInline: previewPadX }" :aria-label="t('排版预览')">
          <div class="reader-settings-preview-head">
            <span><MdIcon name="auto_stories" :size="14" />{{ t('排版预览') }}</span>
            <span>{{ config.fontSize }} px · {{ fontSummary }}</span>
          </div>
          <div :style="previewTextStyle">
            <p :lang="locale" :style="{ fontFamily: resolveFontStack(config.fontFamily) }">{{ t('夜色漫上来，海风把纸页吹得沙沙作响。') }}</p>
            <p lang="en" :style="{ fontFamily: resolveFontStack(config.fontFamily, config.latinFontFamily) }">The tide turns at dusk.</p>
          </div>
        </section>

        <section class="reader-settings-card reader-settings-font" aria-labelledby="reader-font-size-label">
          <div class="reader-settings-row-head">
            <h3 id="reader-font-size-label">{{ t('字号') }}<MdInfoHint :label="t('字号')">{{ t('{0}–{1} px · 自动分页，按书记忆', { 0: NOVEL_FONT_MIN, 1: NOVEL_FONT_MAX }) }}</MdInfoHint></h3>
            <span>{{ config.fontSize }} px</span>
          </div>
          <div class="reader-font-control">
            <button type="button" class="reader-font-step" :disabled="config.fontSize <= NOVEL_FONT_MIN" :title="t('减小字号')" :aria-label="t('减小字号')" @click="reader.changeFontSize(-NOVEL_FONT_STEP)">A−</button>
            <MdRange
              class="reader-font-range"
              variant="bubble"
              :model-value="config.fontSize"
              :min="NOVEL_FONT_MIN"
              :max="NOVEL_FONT_MAX"
              :step="NOVEL_FONT_STEP"
              :value-label="String(config.fontSize)"
              :aria-label="t('小说字号滑块')"
              @update:model-value="reader.setFontSize"
            />
            <button type="button" class="reader-font-step" :disabled="config.fontSize >= NOVEL_FONT_MAX" :title="t('增大字号')" :aria-label="t('增大字号')" @click="reader.changeFontSize(NOVEL_FONT_STEP)">A+</button>
          </div>
        </section>

        <section class="reader-settings-card reader-settings-selects" :aria-label="t('文字排版')">
          <button ref="fontEntry" type="button" class="reader-settings-font-row" aria-haspopup="dialog" aria-controls="reader-font-menu" @click="openFontSettings">
            <span class="reader-settings-font-label">{{ t('字体') }}</span>
            <span class="reader-settings-font-value" :title="fontSummary">
              <span class="reader-settings-font-name">{{ fontDisplayName }}</span>
              <template v-if="latinFontDisplayName">
                <span aria-hidden="true">·</span>
                <span class="reader-settings-font-name">{{ latinFontDisplayName }}</span>
              </template>
              <MdIcon name="chevron_right" :size="18" />
            </span>
          </button>
          <SettingsSelectRow :label="t('行距')" :model-value="config.lineHeight" :options="lineHeightOptions" @update:model-value="value => reader.setLineHeight(String(value))" />
          <SettingsSelectRow v-if="!isVertical" :label="t('页边距')" :model-value="config.pageMargin" :options="pageMarginOptions" @update:model-value="value => reader.setPageMargin(String(value))" />
        </section>
      </template>

      <h3 class="reader-settings-group-label">{{ isVertical && isManga ? t('滚动尺寸') : t('翻页布局') }}</h3>
      <section class="reader-settings-card">
        <MdSegmentedRow
          v-if="!isVertical"
          class="reader-settings-row reader-settings-segment-row"
          label="阅读方向"
          :model-value="config.direction"
          :options="directions"
          @update:model-value="value => reader.setDirection(String(value))"
        />
        <Transition v-bind="expandMotion">
          <MdSegmentedRow
            v-if="!isManga && !isVertical"
            class="reader-settings-row reader-settings-segment-row"
            label="排版方向"
            :model-value="config.verticalText ? 'vertical' : 'horizontal'"
            :options="writingModes"
            @update:model-value="value => reader.setVerticalText(value === 'vertical')"
          />
        </Transition>
        <MdSegmentedRow
          v-if="!isVertical"
          class="reader-settings-row reader-settings-segment-row"
          label="页面布局"
          :model-value="allowSpreadChoice ? config.spread : 1"
          :options="spreadOptions"
          :disabled="!allowSpreadChoice"
          @update:model-value="value => reader.setSpreadCount(Number(value))"
        >
          <template #hint>
            <MdInfoHint v-if="!allowSpreadChoice" :label="t('页面布局')">{{ t('当前屏幕按单页显示，窗口变宽后可选择双页。') }}</MdInfoHint>
          </template>
        </MdSegmentedRow>
        <div v-if="canFollowBookLayout" class="reader-settings-row reader-settings-switch">
          <MdSwitch :model-value="config.followBookLayout" @update:model-value="reader.setFollowBookLayout">{{ t('跟随原书排版') }}</MdSwitch>
        </div>
        <div v-if="isVertical && isManga" class="reader-settings-row">
          <MdSegmentedControl class="reader-settings-segment" :model-value="config.webtoonFit" :options="webtoonFits" :aria-label="t('滚动尺寸')" @update:model-value="reader.setWebtoonFit" />
        </div>
        <div class="reader-settings-row reader-settings-switch reader-settings-availability" :class="{ 'is-unavailable': !canOffsetCover }">
          <MdSwitch :model-value="config.coverOffset" :disabled="!canOffsetCover" :title="t('双页模式下首页单独显示，确保后续跨页大图对齐')" @update:model-value="reader.toggleCoverOffset()">{{ t('首页单排') }}</MdSwitch>
        </div>
      </section>

      <template v-if="isAndroid">
        <h3 class="reader-settings-group-label">{{ t('翻页控制') }}<MdInfoHint :label="t('翻页控制')">{{ t('音量加键上一页、音量减键下一页；该设置全局生效。') }}</MdInfoHint></h3>
        <section class="reader-settings-card reader-settings-row reader-settings-switch">
          <MdSwitch :model-value="settings.volumeKeysTurnPage" :title="t('音量加键上一页、音量减键下一页')" @update:model-value="settings.setVolumeKeysTurnPage">{{ t('音量键翻页') }}</MdSwitch>
        </section>
      </template>

      <section class="reader-settings-card reader-settings-reset-card">
        <button type="button" class="md-text-button reader-settings-reset" @click="resetDefaults">{{ t('恢复默认') }}</button>
      </section>
    </div>

    <div
      id="reader-settings-panel-appearance"
      ref="appearancePanel"
      class="md-drawer-body reader-settings-scroll"
      :class="{ 'is-active': activeTab === 'appearance' }"
      :inert="activeTab !== 'appearance'"
      role="tabpanel"
      aria-labelledby="reader-settings-tab-appearance"
    >
      <h3 class="reader-settings-group-label">{{ t('阅读纸面') }}<MdInfoHint :label="t('阅读纸面')">{{ t('只调整阅读纸面，应用外观仍沿用全局设置。') }}</MdInfoHint></h3>
      <SurfaceModePreview surface="reader" cards />
      <h3 class="reader-settings-group-label">{{ t('翻页方式') }}</h3>
      <section class="reader-settings-card">
        <TransitionModePreview
          :mode="selectedTransitionStyle"
          :scroll-fit="config.webtoonFit"
          :manga="isManga"
        />
        <MdSegmentedRow
          class="reader-settings-row reader-settings-segment-row"
          label="翻页方式"
          centered
          :model-value="selectedTransitionStyle"
          :options="transitionOptions"
          @update:model-value="value => selectTransitionStyle(String(value))"
        />
        <div class="reader-settings-scroll-fit reader-settings-availability" :class="{ 'is-unavailable': !canSetScrollWidth }">
          <SettingsSelectRow :label="t('滚动宽度')" :model-value="config.webtoonFit" :disabled="!canSetScrollWidth" :options="isManga ? webtoonFits : novelScrollWidths" @update:model-value="value => reader.setWebtoonFit(String(value))" />
        </div>
      </section>
      <template v-if="IMAGE_ENHANCE_ENABLED && isManga && imageEnhanceOptions.length > 1">
        <h3 class="reader-settings-group-label">{{ t('画质增强') }}</h3>
        <section class="reader-settings-card">
          <div class="reader-settings-row">
            <MdSegmentedControl
              class="reader-settings-segment reader-settings-segment-solo"
              :model-value="selectedImageEnhance"
              :options="imageEnhanceOptions"
              :aria-label="t('画质增强')"
              @update:model-value="value => reader.setImageEnhance(String(value))"
            />
          </div>
        </section>
      </template>
    </div>

    <div
      id="reader-settings-panel-cover"
      ref="coverPanel"
      class="md-drawer-body reader-settings-scroll"
      :class="{ 'is-active': activeTab === 'cover' }"
      :inert="activeTab !== 'cover'"
      role="tabpanel"
      aria-labelledby="reader-settings-tab-cover"
    >
      <h3 class="reader-settings-group-label">{{ t('当前书本') }}<MdInfoHint :label="t('当前书本')"><p>{{ t('为这本书换一张喜欢的封面') }}</p><p>{{ t('仅保存在本机') }} · {{ t('更换封面不会修改原书文件。') }}</p><p v-if="reader.currentBook?.id.startsWith('demo_')">{{ t('示例书封面仅在本次打开期间保留。') }}</p></MdInfoHint></h3>
      <section class="reader-settings-card reader-settings-cover">
        <div class="reader-cover-preview">
          <img v-if="currentCover" :src="currentCover" :alt="t('当前书本封面')" />
          <div v-else class="reader-cover-placeholder" aria-hidden="true"><MdIcon name="auto_stories" :size="32" /><span>{{ reader.currentBook?.title }}</span></div>
        </div>
        <h3 :title="reader.currentBook?.title">{{ reader.currentBook?.title }}</h3>
        <input ref="coverInput" type="file" accept=".png,.jpg,.jpeg,.webp,.gif,.avif,.bmp" class="hidden" :aria-label="t('选择自定义封面图片')" @change="onCoverSelected" />
        <button type="button" class="md-tonal-button reader-settings-upload" :disabled="coverBusy || (!!reader.currentBook?.remote && !reader.currentBook?.remoteShelf)" @click="coverInput?.click()"><MdIcon name="upload_file" :size="18" />{{ coverBusy ? t('正在保存…') : t('选择封面图片') }}</button>
        <button v-if="hasCustomCover" type="button" class="md-text-button reader-settings-restore-cover" :disabled="coverBusy || (!!reader.currentBook?.remote && !reader.currentBook?.remoteShelf)" @click="saveCover(null)">{{ t('恢复原封面') }}</button>
        <p v-if="coverError" role="alert" class="reader-settings-cover-error">{{ coverError }}</p>
      </section>
    </div>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch, useTemplateRef, onBeforeUnmount } from 'vue';
import { useReaderStore, WEBTOON_FIT_LABELS, NOVEL_FONT_MIN, NOVEL_FONT_MAX, NOVEL_FONT_STEP } from '../stores/reader.ts';
import {
  LATIN_FONT_FOLLOW,
  READER_LINE_HEIGHT_OPTIONS,
  READER_MARGIN_OPTIONS,
  extractInstalledFontName,
  resolveFontLabel,
  resolveFontStack,
  resolveLineHeight
} from '../services/readerLayout.ts';
import { isAndroid } from '../services/platform.ts';
import { DEFAULT_READER_SETTINGS, useSettingsStore } from '../stores/settings.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { TRANSITION_OPTIONS } from '../stores/theme.ts';
import { useUiStore } from '../stores/ui.ts';
import { useViewport } from '../composables/useViewport.ts';
import { useSpringExpand } from '../composables/useSpringExpand.ts';
import MobileBottomSheet from './MobileBottomSheet.vue';
import MdRange from './MdRange.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdSegmentedRow from './MdSegmentedRow.vue';
import MdSwitch from './MdSwitch.vue';
import SurfaceModePreview from './SurfaceModePreview.vue';
import TransitionModePreview from './TransitionModePreview.vue';
import SettingsSelectRow from './SettingsSelectRow.vue';
import MdIcon from './MdIcon.vue';
import MdInfoHint from './MdInfoHint.vue';
import { useI18n } from '../composables/useI18n.ts';
import { hasCustomBookCover, requestBookCover } from '../services/bookCover.ts';
import { hasEpubShadowContent } from '../services/epubColumns.ts';
import type { ImageEnhanceMode } from '../services/anime4kShaders.ts';
import { IMAGE_ENHANCE_ENABLED, probeImageEnhanceSupport } from '../services/imageUpscaler.ts';

const { t, locale } = useI18n();

const reader = useReaderStore();
const shelf = useShelfStore();
const coverInput = shallowRef<HTMLInputElement | null>(null);
const coverBusy = ref(false);
const coverError = ref('');
const coverBook = computed(() => shelf.library.find(book => book.id === reader.currentBook?.id));
const currentCover = computed(() => shelf.coverFor(coverBook.value));
const hasCustomCover = computed(() => !!coverBook.value && hasCustomBookCover(coverBook.value));
watch(() => reader.currentBook?.id, () => { coverError.value = ''; });

async function saveCover(file: File | null) {
  if (coverBusy.value) return;
  coverError.value = '';
  coverBusy.value = true;
  try {
    await reader.setCustomCover(file);
  } catch (err) {
    coverError.value = (err as Error).message || t('封面保存失败，请重试');
  } finally {
    coverBusy.value = false;
  }
}

function onCoverSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) saveCover(file);
}
const ui = useUiStore();
const settings = useSettingsStore();
const { isPhone, isCompact } = useViewport();
const config = reader.layoutConfig;
const lineHeightOptions = READER_LINE_HEIGHT_OPTIONS.map(option => ({ value: option.value, label: option.label }));
const pageMarginOptions = READER_MARGIN_OPTIONS.map(option => ({ value: option.value, label: option.label }));
const fontDisplayName = computed(() => {
  const info = resolveFontLabel(config.fontFamily);
  return info.translate ? t(info.text) : info.text;
});
const latinFontDisplayName = computed(() => extractInstalledFontName(config.latinFontFamily));
const fontSummary = computed(() =>
  latinFontDisplayName.value
    ? `${fontDisplayName.value} · ${latinFontDisplayName.value}`
    : fontDisplayName.value
);
const previewTextStyle = computed(() => ({
  fontSize: `${config.fontSize}px`,
  lineHeight: String(resolveLineHeight(config.lineHeight))
}));
const settingsOpen = computed(() => ui.settingsOpen);
const sheet = useTemplateRef<InstanceType<typeof MobileBottomSheet>>('sheet');
const layoutPanel = useTemplateRef<HTMLElement>('layoutPanel');
const appearancePanel = useTemplateRef<HTMLElement>('appearancePanel');
const coverPanel = useTemplateRef<HTMLElement>('coverPanel');
const activeScrollPanel = computed(() => (
  activeTab.value === 'layout'
    ? layoutPanel.value
    : activeTab.value === 'appearance'
      ? appearancePanel.value
      : coverPanel.value
));
const fontEntry = useTemplateRef<HTMLButtonElement>('fontEntry');
let layoutScrollBeforeFont = 0;
const expand = useSpringExpand();
// 条件行共用同一套物理弹簧：进出场直接写 DOM 高度，不引入外层包裹节点。
const expandMotion = {
  css: false,
  onBeforeEnter: expand.onBeforeEnter,
  onEnter: expand.onEnter,
  onBeforeLeave: expand.onBeforeLeave,
  onLeave: expand.onLeave,
  onEnterCancelled: expand.onCancelled,
  onLeaveCancelled: expand.onCancelled
};

const isVertical = computed(() => config.direction === 'vertical');
const isManga = computed(() => reader.currentBook?.type === 'manga' || reader.currentBook?.format === 'pdf');
const canFollowBookLayout = computed(() => hasEpubShadowContent(reader.currentBook));
const allowSpreadChoice = computed(() => isManga.value ? !isPhone.value : !isCompact.value);
const canOffsetCover = computed(() => !isVertical.value && allowSpreadChoice.value && config.spread === 2);
const pendingTransitionStyle = ref<string | null>(null);
const selectedTransitionStyle = computed(() => pendingTransitionStyle.value ?? reader.transitionStyle);
const canSetScrollWidth = computed(() => selectedTransitionStyle.value === 'scroll');
let transitionFrame = 0;

function cancelPendingTransitionStyle() {
  cancelAnimationFrame(transitionFrame);
  transitionFrame = 0;
  pendingTransitionStyle.value = null;
}

function selectTransitionStyle(style: string) {
  cancelPendingTransitionStyle();
  if ((style === 'scroll') === isVertical.value) {
    reader.setTransitionStyle(style);
    return;
  }

  pendingTransitionStyle.value = style;
  // 让胶囊先绘制一帧，再挂载另一种阅读视图或重排小说。
  transitionFrame = requestAnimationFrame(() => {
    transitionFrame = requestAnimationFrame(() => {
      transitionFrame = 0;
      reader.setTransitionStyle(style);
      pendingTransitionStyle.value = null;
    });
  });
}

watch(() => reader.currentBook?.id, cancelPendingTransitionStyle, { flush: 'sync' });
onBeforeUnmount(cancelPendingTransitionStyle);

const directions = [
  { value: 'ltr', label: '从左到右', title: '普通排版' },
  { value: 'rtl', label: '从右到左', title: '日漫' }
];

const writingModes = [
  { value: 'horizontal', label: '横排' },
  { value: 'vertical', label: '竖排', title: '文字从上往下，各列从右往左排列' }
];

const transitionOptions = TRANSITION_OPTIONS.map(({ value, label }) => ({ value, label }));

const spreadOptions = [
  { value: 1, label: '单页' },
  { value: 2, label: '双页' }
];

const webtoonFits = [
  { value: 'screen', label: WEBTOON_FIT_LABELS.screen },
  { value: 'medium', label: WEBTOON_FIT_LABELS.medium },
  { value: 'wide', label: WEBTOON_FIT_LABELS.wide }
];

const novelScrollWidths = [
  { value: 'screen', label: '窄' },
  { value: 'medium', label: '标准' },
  { value: 'wide', label: '宽' }
];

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
  const current = config.imageEnhance;
  if (imageEnhanceOptions.value.some(opt => opt.value === current)) return current;
  return current === 'anime4k' && enhanceSupport.webgl2 ? 'cas' : 'off';
});

// 恢复默认：全部走 store 已有的公开动作，不改动 store API
function resetDefaults() {
  reader.setDirection('ltr');
  reader.setVerticalText(false);
  reader.setFollowBookLayout(DEFAULT_READER_SETTINGS.followBookLayout);
  if (reader.layoutConfig.spread !== 2) reader.setSpreadCount(2);
  if (!reader.layoutConfig.coverOffset) reader.toggleCoverOffset();
  reader.setWebtoonFit('screen');
  reader.setFontSize(DEFAULT_READER_SETTINGS.fontSize);
  reader.setFontFamily('song');
  reader.setLatinFontFamily(LATIN_FONT_FOLLOW);
  reader.setLineHeight('normal');
  reader.setPageMargin('normal');
  reader.setImageEnhance('off');
}

type SettingsTab = 'layout' | 'appearance' | 'cover';
const activeTab = ref<SettingsTab>('appearance');
watch([activeTab, () => coverBook.value?.id], ([tab]) => {
  if (tab === 'cover' && coverBook.value) requestBookCover(coverBook.value);
});
const tabs: { value: SettingsTab; label: string }[] = [
  { value: 'appearance', label: '外观' },
  { value: 'layout', label: '排版' },
  { value: 'cover', label: '封面' }
];

const previewPadX = computed(() => (config.pageMargin === 'narrow' ? '16px' : config.pageMargin === 'wide' ? '28px' : '20px'));
watch(settingsOpen, open => {
  if (open) activeTab.value = ui.fontMenuFromSettings ? 'layout' : 'appearance';
});

function openFontSettings() {
  layoutScrollBeforeFont = layoutPanel.value?.scrollTop ?? 0;
  ui.openFontMenuFromSettings();
}

function restoreFontEntry() {
  const panel = layoutPanel.value;
  if (!ui.fontMenuFromSettings || !panel) return;
  panel.scrollTop = layoutScrollBeforeFont;
  fontEntry.value?.focus({ preventScroll: true });
}

function selectTab(tab: SettingsTab) {
  if (tab === activeTab.value) return;
  const panel = sheet.value?.body?.querySelector<HTMLElement>(`#reader-settings-panel-${tab}`);
  if (panel) panel.scrollTop = 0;
  activeTab.value = tab;
}
</script>

<style scoped>
:global(#reader-settings-drawer.md-mobile-sheet) {
  border-radius: 24px 24px 0 0;
}
:global(#reader-settings-drawer .mobile-sheet-drag-zone.is-prominent) {
  height: 18px;
}
:global(#reader-settings-drawer .has-inline-tabs) {
  flex-wrap: wrap;
  min-height: 68px;
  gap: 10px;
  padding: 14px 16px;
}
:global(#reader-settings-drawer .has-inline-tabs .md-drawer-title) { font-size: 17px; }
:global(#reader-settings-drawer .has-inline-tabs .md-icon-button) { position: relative; width: 36px; height: 36px; }
:global(#reader-settings-drawer .has-inline-tabs .md-icon-button::after) {
  position: absolute;
  inset: -4px;
  content: '';
}
:global(#reader-settings-drawer .has-inline-tabs .md-icon-button svg) { width: 18px; height: 18px; }
:global(#reader-settings-drawer .md-drawer-heading) { flex-basis: auto; }
.reader-drawer-tabs { max-width: 100%; margin-inline-start: auto; border-radius: 999px; }
.reader-drawer-tabs :deep(.md-segmented-options),
.reader-drawer-tabs :deep(.md-segmented-labels) {
  grid-template-columns: repeat(var(--md-segment-count), minmax(46px, 1fr));
}
.reader-drawer-tabs :deep(.md-segmented-option) {
  min-height: 32px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
}
.reader-font-step:focus-visible { outline: 2px solid var(--md-primary); outline-offset: 3px; }
:global(.md-mobile-sheet-body.reader-settings-panels:last-child) {
  position: relative;
  overflow: hidden;
  padding: 0;
}
.reader-settings-scroll {
  position: absolute;
  inset: 0;
  padding: 0 16px max(20px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  overflow-anchor: none;
  scrollbar-width: none;
  -ms-overflow-style: none;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 150ms ease, visibility 0s linear 150ms;
}
.reader-settings-scroll::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}
.reader-settings-scroll.is-active {
  z-index: 1;
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition-delay: 0s;
}
.reader-settings-card {
  margin-bottom: 14px;
  overflow: hidden;
  border-radius: 20px;
  background: var(--md-surface);
  color: var(--md-on-surface);
}
.reader-settings-preview { padding-block: 14px; }
.reader-settings-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--md-on-surface-variant);
  font-size: 11px;
}
.reader-settings-preview-head span:first-child { display: inline-flex; align-items: center; gap: 5px; }
.reader-settings-preview p {
  display: -webkit-box;
  margin-top: 8px;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  letter-spacing: 0.01em;
}
.reader-settings-preview p + p { margin-top: var(--md-space-75); }
.reader-settings-font { padding: 14px 16px; }
.reader-settings-row-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.reader-settings-row-head h3 { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; }
.reader-settings-row-head > span { color: var(--md-on-surface-variant); font-size: 12px; }
.reader-font-control { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
.reader-font-range { min-width: 0; flex: 1; --md-range-halo: var(--md-surface); }
.reader-font-range.is-bubble :deep(.md-range-tick) { display: none; }
.reader-font-range.is-bubble :deep(.md-range-track) { background: var(--md-surface-highest); }
.reader-font-range.is-bubble :deep(.md-range-thumb) {
  background: var(--md-primary);
  color: var(--md-on-primary);
  box-shadow: 0 0 0 3px var(--md-surface);
}
.reader-font-step {
  position: relative;
  width: 34px;
  height: 34px;
  flex: 0 0 34px;
  padding: 0;
  border-radius: 50%;
  background: var(--md-surface-low);
  color: var(--md-on-surface);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 150ms ease;
}
.reader-font-step::after {
  position: absolute;
  inset: -5px;
  content: '';
}
.reader-font-step:disabled { opacity: 0.35; cursor: default; }
.reader-settings-font-row {
  position: relative;
  display: flex;
  width: 100%;
  min-height: 48px;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 16px;
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.reader-settings-font-row:focus-visible { outline: 2px solid var(--md-primary); outline-offset: -4px; border-radius: 14px; }
.reader-settings-font-label { flex: 1; min-width: 0; font-size: 13px; font-weight: 500; }
.reader-settings-font-value {
  display: inline-flex;
  min-width: 0;
  max-width: 62%;
  align-items: center;
  gap: 4px;
  color: var(--md-on-surface-variant);
  font-size: 12px;
}
.reader-settings-font-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.reader-settings-font-value > [aria-hidden="true"] { flex: none; }
.reader-settings-selects :deep(.settings-select-row) { min-height: 48px; padding: 10px 16px; gap: 8px; }
.reader-settings-selects :deep(.settings-select-label) { font-size: 13px; }
.reader-settings-selects :deep(.settings-select-control) { font-size: 12px; }
.reader-settings-selects :deep(.settings-select-row > svg) { width: 18px; height: 18px; }
.reader-settings-selects :deep(.reader-settings-font-row + .settings-select-row)::before,
.reader-settings-selects :deep(.settings-select-row + .settings-select-row)::before,
.reader-settings-row + .reader-settings-row::before {
  position: absolute;
  top: 0;
  right: 16px;
  left: 16px;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  content: '';
}
.reader-settings-group-label { display: flex; align-items: center; gap: 6px; margin: 18px 12px 8px; color: var(--md-on-surface-variant); font-size: 12px; font-weight: 600; }
.reader-settings-group-label:first-child { margin-top: 2px; }
.reader-settings-row { position: relative; padding: 10px 16px; }
.reader-settings-segment-row { min-height: 48px; padding-block: 7px; }
.reader-settings-segment-row :deep(.md-segmented-row-label) { font-size: 13px; font-weight: 500; }
.reader-settings-segment-row:not(.is-centered) :deep(.md-segmented-row-control) {
  min-inline-size: min(164px, 100%);
}
.reader-settings-segment-row.is-centered { padding-block: 8px 12px; }
.reader-settings-segment-row.is-centered :deep(.md-segmented-row-control) {
  width: 100%;
  min-inline-size: 0;
}
.reader-settings-segment-row :deep(.md-segmented-option) {
  min-height: 32px;
  padding: 4px 10px;
  font-size: 12px;
}
.reader-settings-segment-row :deep(button.md-segmented-option::after) {
  inset: -6px 0;
}
.reader-settings-scroll-fit { position: relative; }
.reader-settings-scroll-fit :deep(.settings-select-row) { min-height: 46px; padding: 8px 16px; gap: 8px; }
.reader-settings-scroll-fit::before {
  position: absolute;
  top: 0;
  right: 16px;
  left: 16px;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  content: '';
}
.reader-settings-scroll-fit :deep(.settings-select-label) { font-size: 13px; }
.reader-settings-scroll-fit :deep(.settings-select-control) { font-size: 12px; }
.reader-settings-scroll-fit :deep(.settings-select-row > svg) { width: 18px; height: 18px; }
.reader-settings-segment,
.reader-settings-segment-row {
  --md-segmented-bg: var(--md-surface-low);
}
.reader-settings-segment { margin-top: 10px; }
.reader-settings-segment-solo { margin-top: 0; }
.reader-settings-segment :deep(.md-segmented-option) { min-height: 36px; padding-inline: 6px; font-size: 12px; }
.reader-settings-switch { padding-block: 2px; font-size: 13px; font-weight: 500; }
.reader-settings-switch :deep(.md-switch-row) { min-height: 44px; }
.reader-settings-switch :deep(.md-switch-track) { width: 44px; height: 26px; }
.reader-settings-switch :deep(.md-switch-thumb) {
  left: 3px;
  width: 20px;
  height: 20px;
  transform: translate3d(calc(18px * var(--switch-progress)), -50%, 0);
}
.reader-settings-availability { transition: opacity 200ms ease; }
.reader-settings-availability.is-unavailable { opacity: 0.45; pointer-events: none; }
.reader-settings-availability :deep(button:disabled) { opacity: 1; }

.reader-settings-cover { padding: 24px 18px 20px; text-align: center; }
.reader-cover-preview { width: 140px; aspect-ratio: 3 / 4; margin: 0 auto 20px; overflow: hidden; border-radius: 6px 13px 13px 6px; background: var(--md-primary-container); box-shadow: 0 8px 20px color-mix(in oklab, var(--md-shadow-color-soft) 12%, transparent); }
.reader-cover-preview img { width: 100%; height: 100%; object-fit: cover; }
.reader-cover-placeholder { display: flex; height: 100%; flex-direction: column; justify-content: center; align-items: center; gap: 20px; padding: 20px; color: var(--md-on-primary-container); }
.reader-cover-placeholder > svg { flex: none; }
.reader-cover-placeholder span {
  display: -webkit-box;
  max-width: 100%;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  font-family: 'Songti SC', serif;
  font-size: 20px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.reader-settings-cover > h3 {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.reader-settings-upload { width: 100%; margin-top: 18px; }
.reader-settings-restore-cover { width: 100%; margin-top: 6px; }
.reader-settings-cover-error { margin-top: 12px; color: var(--md-error); font-size: 12px; line-height: 1.7; }
.reader-settings-reset-card { padding: 4px; border-radius: 16px; }
.reader-settings-reset { width: 100%; min-height: 40px; border-radius: 12px; color: var(--md-on-surface-variant); font-size: 13px; }
@media (hover: hover) and (pointer: fine) {
  .reader-font-step:hover:not(:disabled) { background: var(--md-surface-high); }
}
@media (max-width: 899px) {
  :global(#reader-settings-drawer .has-inline-tabs) {
    min-height: 52px;
    gap: 8px;
    padding: 4px 14px 10px;
  }
  :global(#reader-settings-drawer .has-inline-tabs .md-drawer-title) { font-size: 16px; }
  :global(#reader-settings-drawer .has-inline-tabs .md-icon-button) { width: 34px; height: 34px; }
  :global(#reader-settings-drawer .has-inline-tabs .md-icon-button svg) { width: 17px; height: 17px; }
  .reader-drawer-tabs :deep(.md-segmented-options),
  .reader-drawer-tabs :deep(.md-segmented-labels) {
    grid-template-columns: repeat(var(--md-segment-count), minmax(42px, 1fr));
  }
  .reader-drawer-tabs :deep(.md-segmented-option) {
    min-height: 30px;
    padding: 4px 8px;
  }
  .reader-settings-scroll {
    padding: 0 14px max(20px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
  .reader-settings-card {
    margin-bottom: 12px;
    border-radius: 18px;
  }
  .reader-settings-preview {
    padding-block: 12px;
  }
  .reader-settings-font {
    padding: 12px 14px;
  }
  .reader-settings-group-label {
    margin: 14px 10px 6px;
  }
  .reader-settings-segment-row:not(.is-centered) :deep(.md-segmented-row-control) {
    min-inline-size: min(152px, 100%);
  }
  .reader-settings-segment-row :deep(.md-segmented-option) {
    padding: 4px 8px;
  }
  .reader-settings-segment-row.is-centered :deep(.md-segmented-option) {
    padding-inline: 2px;
    font-size: 11.5px;
  }
  .reader-settings-cover {
    padding: 18px 14px 16px;
  }
  .reader-cover-preview {
    width: 120px;
    margin-bottom: 14px;
  }
  .reader-cover-placeholder {
    gap: 14px;
    padding: 14px;
  }
  .reader-cover-placeholder span {
    font-size: 17px;
    line-height: 1.5;
  }
  .reader-settings-upload {
    min-height: 40px;
    margin-top: 14px;
    font-size: 13px;
  }
  .reader-settings-restore-cover {
    min-height: 36px;
    margin-top: 4px;
    font-size: 12.5px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .reader-settings-scroll,
  .reader-settings-availability { transition: none; }
}
</style>
