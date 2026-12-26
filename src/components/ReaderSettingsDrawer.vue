<template>
  <MobileBottomSheet
    ref="sheet"
    reader
    tall
    inline-tabs
    animate-title
    preserve-body-on-resize
    :open="drawerOpen"
    :resize-page="page"
    :page-direction="pageDirection"
    panel-id="reader-settings-drawer"
    title-id="reader-settings-title"
    :title="page === 'font' ? t('字体') : t('阅读设置')"
    :close-label="page === 'font' ? t('关闭字体卡片') : t('关闭阅读设置')"
    :back-label="page === 'font' && ui.fontMenuFromSettings ? t('返回设置') : ''"
    body-class="reader-settings-panels"
    :footer-class="page === 'font' ? 'reader-font-search-wrap' : 'is-fade-only'"
    :scroll-target="activeScrollPanel"
    @back="handleBack"
    @close="handleClose"
    @cancel="handleCancel"
    @opened="onOpened"
    @page-enter="onPageEnter"
    @page-entered="onPageEntered"
    @panel-keydown="onPanelKeydown"
  >
    <template #status>
      <MdSegmentedControl
        v-if="page === 'settings'"
        class="reader-drawer-tabs"
        data-sheet-no-drag
        :model-value="activeTab"
        :options="tabs"
        tab-id-prefix="reader-settings"
        aria-label="阅读设置分类"
        @update:model-value="selectTab"
      />
      <MdSegmentedControl
        v-else
        class="reader-drawer-tabs"
        data-sheet-no-drag
        :model-value="fontTab"
        :options="fontTabs"
        tab-id-prefix="reader-font"
        :aria-label="t('字体分类')"
        @update:model-value="selectFontTab"
      />
    </template>

    <template v-if="page === 'settings'">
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
        <TypographyPreviewCard
          :font-size="config.fontSize"
          :font-family="config.fontFamily"
          :latin-font-family="config.latinFontFamily"
          :line-height="config.lineHeight"
          :page-margin="config.pageMargin"
          :vertical-text="config.verticalText && !isVertical"
          :font-summary="fontSummary"
          :book-excerpt="previewBookExcerpt"
        />

        <section class="reader-settings-card reader-settings-font" aria-labelledby="reader-font-size-label">
          <div class="reader-settings-row-head">
            <h3 id="reader-font-size-label">{{ t('字号') }}<MdInfoHint :label="t('字号')">{{ t('{0}–{1} px · 自动分页，按书记忆', { 0: NOVEL_FONT_MIN, 1: NOVEL_FONT_MAX }) }}</MdInfoHint></h3>
            <span>{{ config.fontSize }} px</span>
          </div>
          <div class="reader-font-control">
            <button type="button" class="reader-font-step" :disabled="config.fontSize <= NOVEL_FONT_MIN" :aria-label="t('减小字号')" @click="reader.changeFontSize(-NOVEL_FONT_STEP)">A−</button>
            <MdRange
              class="reader-font-range"
              :model-value="config.fontSize"
              :min="NOVEL_FONT_MIN"
              :max="NOVEL_FONT_MAX"
              :step="NOVEL_FONT_STEP"
              show-ticks
              show-value-indicator
              :value-label="`${config.fontSize} px`"
              :aria-label="t('小说字号滑块')"
              :aria-value-text="`${config.fontSize} px`"
              @update:model-value="reader.setFontSize"
            />
            <button type="button" class="reader-font-step" :disabled="config.fontSize >= NOVEL_FONT_MAX" :aria-label="t('增大字号')" @click="reader.changeFontSize(NOVEL_FONT_STEP)">A+</button>
          </div>
        </section>

        <section class="reader-settings-card reader-settings-selects" :aria-label="t('文字排版')">
          <button ref="fontEntry" type="button" class="reader-settings-font-row" @click="openFontSettings">
            <span class="reader-settings-font-label">{{ t('字体') }}</span>
            <span class="reader-settings-font-value">
              <span class="reader-settings-font-name">{{ fontDisplayName }}</span>
              <template v-if="latinFontDisplayName">
                <span aria-hidden="true">·</span>
                <span class="reader-settings-font-name">{{ latinFontDisplayName }}</span>
              </template>
              <MdIcon name="chevron_right" :size="18" />
            </span>
          </button>
          <SettingsSelectRow :label="t('行距')" :model-value="config.lineHeight" :options="lineHeightOptions" @update:model-value="value => reader.setLineHeight(String(value))" />
          <SettingsSelectRow :label="t('页边距')" :model-value="config.pageMargin" :options="pageMarginOptions" @update:model-value="value => reader.setPageMargin(String(value))" />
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
          <MdSwitch :model-value="config.coverOffset" :disabled="!canOffsetCover" @update:model-value="reader.toggleCoverOffset()">{{ t('首页单排') }}</MdSwitch>
        </div>
      </section>

      <template v-if="isAndroid">
        <h3 class="reader-settings-group-label">{{ t('翻页控制') }}<MdInfoHint :label="t('翻页控制')">{{ t('音量加键上一页、音量减键下一页；该设置全局生效。') }}</MdInfoHint></h3>
        <section class="reader-settings-card reader-settings-row reader-settings-switch">
          <MdSwitch :model-value="settings.volumeKeysTurnPage" @update:model-value="settings.setVolumeKeysTurnPage">{{ t('音量键翻页') }}</MdSwitch>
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
          :scroll-fit="isManga ? config.webtoonFit : novelScrollFit"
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
    </template>

    <div
      v-else
      ref="fontPanel"
      class="md-drawer-body reader-settings-scroll is-active reader-font-scroll"
    >
      <ReaderFontContent
        ref="fontContent"
        :active-tab="fontTab"
        :query="fontQuery"
        :active="drawerOpen && page === 'font'"
      />
    </div>

    <template #footer>
      <div v-if="page === 'font'" class="reader-font-search">
        <MdIcon name="search" :size="20" />
        <input ref="fontSearchInput" v-model="fontQuery" type="search" :placeholder="t('搜索字体')" :aria-label="t('搜索已安装字体')" autocomplete="off" />
        <MdIconButton v-if="fontQuery" type="button" preserve-user-activation class="reader-font-clear" :aria-label="t('清除字体搜索')" @click="clearFontSearch"><MdIcon name="close" :size="18" /></MdIconButton>
      </div>
    </template>

  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch, useTemplateRef, onBeforeUnmount } from 'vue';
import { useReaderStore, WEBTOON_FIT_LABELS, NOVEL_FONT_MIN, NOVEL_FONT_MAX, NOVEL_FONT_STEP } from '../stores/reader.ts';
import {
  LATIN_FONT_FOLLOW,
  READER_LINE_HEIGHT_OPTIONS,
  READER_MARGIN_OPTIONS,
  extractInstalledFontName,
  resolveFontLabel
} from '../services/readerLayout.ts';
import { isAndroid } from '../services/platform.ts';
import { DEFAULT_READER_SETTINGS, useSettingsStore } from '../stores/settings.ts';
import { defaultReadingDirectionForBook } from '../services/shelfSections.ts';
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
import TypographyPreviewCard from './TypographyPreviewCard.vue';
import SettingsSelectRow from './SettingsSelectRow.vue';
import ReaderFontContent from './ReaderFontContent.vue';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdInfoHint from './MdInfoHint.vue';
import { useI18n } from '../composables/useI18n.ts';
import { extractBookmarkExcerpt } from '../services/bookmarks.ts';
import { hasEpubShadowContent } from '../services/epubColumns.ts';
import type { ImageEnhanceMode } from '../services/anime4kShaders.ts';
import { IMAGE_ENHANCE_ENABLED, probeImageEnhanceSupport } from '../services/imageUpscaler.ts';

type SettingsDrawerPage = 'settings' | 'font';
type FontTab = 'cjk' | 'latin';

const { t } = useI18n();

const reader = useReaderStore();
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
const drawerOpen = computed(() => ui.settingsOpen || ui.fontMenuOpen);
const page = computed<SettingsDrawerPage>(() => (ui.fontMenuOpen ? 'font' : 'settings'));
const pageDirection = ref<'forward' | 'backward'>('forward');
const fontTab = computed<FontTab>(() => ui.fontMenuTab);
const fontTabs: { value: FontTab; label: string }[] = [
  { value: 'cjk', label: '中文' },
  { value: 'latin', label: '英文' }
];
const fontQuery = ref('');
const fontSearchInput = shallowRef<HTMLInputElement | null>(null);
const sheet = useTemplateRef<InstanceType<typeof MobileBottomSheet>>('sheet');
const layoutPanel = useTemplateRef<HTMLElement>('layoutPanel');
const appearancePanel = useTemplateRef<HTMLElement>('appearancePanel');
const fontPanel = useTemplateRef<HTMLElement>('fontPanel');
const fontContent = useTemplateRef<InstanceType<typeof ReaderFontContent>>('fontContent');
const activeScrollPanel = computed(() => (
  page.value === 'font'
    ? fontPanel.value
    : activeTab.value === 'layout' ? layoutPanel.value : appearancePanel.value
));
const fontEntry = useTemplateRef<HTMLButtonElement>('fontEntry');
let layoutScrollBeforeFont = 0;
let pendingRestoreFontEntry = false;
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
const novelScrollFit = computed(() => (
  config.pageMargin === 'narrow' ? 'wide' : config.pageMargin === 'wide' ? 'screen' : 'medium'
));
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
  reader.setVerticalText(false);
  reader.setDirection(defaultReadingDirectionForBook(reader.currentBook));
  reader.setFollowBookLayout(DEFAULT_READER_SETTINGS.followBookLayout);
  if (reader.layoutConfig.spread !== 2) reader.setSpreadCount(2);
  if (!reader.layoutConfig.coverOffset) reader.toggleCoverOffset();
  reader.setWebtoonFit('screen');
  reader.setFontSize(DEFAULT_READER_SETTINGS.fontSize);
  reader.setFontFamily(DEFAULT_READER_SETTINGS.fontFamily);
  reader.setLatinFontFamily(LATIN_FONT_FOLLOW);
  reader.setLineHeight('normal');
  reader.setPageMargin('normal');
  reader.setImageEnhance('off');
}

type SettingsTab = 'layout' | 'appearance';
const activeTab = ref<SettingsTab>('appearance');
const tabs: { value: SettingsTab; label: string }[] = [
  { value: 'appearance', label: '外观' },
  { value: 'layout', label: '排版' }
];

const previewBookExcerpt = computed(() => {
  if (!drawerOpen.value || page.value !== 'settings' || isManga.value) return '';
  const currentPage = reader.activePages[reader.currentIndex];
  const chapterIndex = typeof currentPage?.chapterIndex === 'number' ? currentPage.chapterIndex : -1;
  const chapter = chapterIndex >= 0 ? reader.currentBook?.chapters?.[chapterIndex] : null;
  return extractBookmarkExcerpt(currentPage, {
    chapter,
    chapterTitle: String(currentPage?.chapterTitle || currentPage?.title || '')
  });
});

watch(page, (next, previous) => {
  if (!drawerOpen.value || !previous || next === previous) return;
  pageDirection.value = next === 'font' ? 'forward' : 'backward';
  if (next === 'font') {
    fontQuery.value = '';
  } else if (previous === 'font') {
    pendingRestoreFontEntry = true;
  }
}, { flush: 'sync' });

watch(drawerOpen, open => {
  if (!open) {
    pendingRestoreFontEntry = false;
    fontQuery.value = '';
    return;
  }
  pageDirection.value = 'forward';
  if (page.value === 'settings') {
    activeTab.value = ui.fontMenuFromSettings ? 'layout' : 'appearance';
  } else {
    fontQuery.value = '';
  }
});

function openFontSettings() {
  layoutScrollBeforeFont = layoutPanel.value?.scrollTop ?? 0;
  pageDirection.value = 'forward';
  ui.openFontMenuFromSettings();
}

function handleBack() {
  if (page.value === 'font' && ui.fontMenuFromSettings) {
    pageDirection.value = 'backward';
    ui.returnToSettingsFromFontMenu();
    return;
  }
  handleClose();
}

function handleClose() {
  if (page.value === 'font' && !ui.settingsOpen) {
    ui.closeFontMenu();
    return;
  }
  ui.closeSettings();
}

function handleCancel() {
  if (page.value === 'font' && ui.fontMenuFromSettings) {
    handleBack();
    return;
  }
  handleClose();
}

function onOpened() {
  if (page.value === 'font') {
    fontContent.value?.focusSelectedFont(fontPanel.value);
    return;
  }
  restoreFontEntry(true);
}

function onPageEnter(element?: Element) {
  if (page.value === 'settings' && pendingRestoreFontEntry) {
    const panel = layoutPanel.value ?? element?.querySelector<HTMLElement>('#reader-settings-panel-layout') ?? null;
    if (panel) panel.scrollTop = layoutScrollBeforeFont;
  }
}

function onPageEntered() {
  if (page.value === 'font') {
    fontContent.value?.focusSelectedFont(fontPanel.value);
    return;
  }
  if (pendingRestoreFontEntry) {
    pendingRestoreFontEntry = false;
    restoreFontEntry(true);
  }
}

function restoreFontEntry(focus = false) {
  const panel = layoutPanel.value;
  if (!ui.fontMenuFromSettings || !panel) return;
  panel.scrollTop = layoutScrollBeforeFont;
  if (focus) fontEntry.value?.focus({ preventScroll: true });
}

function selectTab(tab: SettingsTab) {
  if (tab === activeTab.value) return;
  const panel = sheet.value?.body?.querySelector<HTMLElement>(`#reader-settings-panel-${tab}`);
  if (panel) panel.scrollTop = 0;
  activeTab.value = tab;
}

function selectFontTab(tab: FontTab) {
  if (tab === ui.fontMenuTab) return;
  ui.fontMenuTab = tab;
  fontQuery.value = '';
  void nextTick(() => {
    if (fontPanel.value) fontPanel.value.scrollTop = 0;
  });
}

function clearFontSearch() {
  fontQuery.value = '';
  fontSearchInput.value?.focus();
}

function onPanelKeydown(event: KeyboardEvent) {
  if (page.value === 'font') fontContent.value?.onKeydown(event);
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
:global(#reader-settings-drawer .has-inline-tabs .md-icon-button .md3-icon) { width: 18px; height: 18px; font-size: 18px; }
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
:global(#reader-settings-drawer .md-mobile-sheet-body.reader-settings-panels) {
  position: relative;
  overflow: hidden;
  padding: 0;
}
:global(#reader-settings-drawer .md-sheet-page) {
  position: relative;
  width: 100%;
  height: 100%;
}
.reader-settings-scroll {
  position: absolute;
  inset: 0;
  padding: var(--md-sheet-topbar-height, 68px) 16px max(calc(var(--md-sheet-footer-height, 28px) + 12px), var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  scroll-padding-block: calc(var(--md-sheet-topbar-height, 68px) + 12px) calc(var(--md-sheet-footer-height, 28px) + 16px);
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
.reader-settings-card:last-child { margin-bottom: 0; }

.reader-settings-font { padding: 14px 16px; }
.reader-settings-row-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.reader-settings-row-head h3 { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; }
.reader-settings-row-head > span { color: var(--md-on-surface-variant); font-size: 12px; }
.reader-font-control { display: flex; align-items: center; gap: 10px; margin-top: 6px; }
.reader-font-range { min-width: 0; flex: 1; --md-range-halo: var(--md-surface); }
html[data-surface-material="frosted"] .reader-font-range {
  --md-range-halo: transparent;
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
.reader-settings-selects :deep(.settings-select-row > .md3-icon) { width: 18px; height: 18px; font-size: 18px; }
.reader-settings-selects :deep(.reader-settings-font-row + .settings-select-row)::before,
.reader-settings-selects :deep(.settings-select-row + .settings-select-row)::before,
.reader-settings-row + .reader-settings-row::before {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
  content: '';
}
.reader-settings-group-label { display: flex; align-items: center; gap: 3px; margin: 18px 12px 8px; color: var(--md-on-surface-variant); font-size: 12px; font-weight: 600; }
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

.reader-settings-reset-card { padding: 4px; border-radius: 16px; }
.reader-settings-reset { width: 100%; min-height: 40px; border-radius: 12px; color: var(--md-on-surface-variant); font-size: 13px; }
:global(.md-mobile-sheet-footer.reader-font-search-wrap) {
  padding: 10px 16px max(14px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
}
.reader-font-search { display: flex; min-height: 42px; align-items: center; gap: 8px; padding-left: 14px; overflow: hidden; border-radius: 999px; background: var(--md-surface); color: var(--md-on-surface-variant); }
.reader-font-search > .md3-icon { width: 18px; height: 18px; font-size: 18px; flex: none; }
.reader-font-search input { width: 0; min-width: 0; min-height: 42px; flex: 1; padding-right: 12px; border: 0; outline: none; background: transparent; color: var(--md-on-surface); font-size: 13px; }
.reader-font-search input::placeholder { color: var(--md-on-surface-variant); opacity: 1; }
.reader-font-search input::-webkit-search-cancel-button { appearance: none; }
.reader-font-clear { display: grid; width: 40px; height: 40px; flex: none; place-items: center; color: var(--md-on-surface-variant); }
.reader-font-search:focus-within { outline: 2px solid var(--md-primary); outline-offset: -2px; }
.reader-font-clear:focus-visible { outline: 2px solid var(--md-primary); outline-offset: -3px; }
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
  :global(#reader-settings-drawer .has-inline-tabs .md-icon-button .md3-icon) { width: 17px; height: 17px; font-size: 17px; }
  .reader-drawer-tabs :deep(.md-segmented-options),
  .reader-drawer-tabs :deep(.md-segmented-labels) {
    grid-template-columns: repeat(var(--md-segment-count), minmax(42px, 1fr));
  }
  .reader-drawer-tabs :deep(.md-segmented-option) {
    min-height: 30px;
    padding: 4px 8px;
  }
  .reader-settings-scroll {
    padding: var(--md-sheet-topbar-height, 70px) 14px max(calc(var(--md-sheet-footer-height, 28px) + 12px), var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
    scroll-padding-block: calc(var(--md-sheet-topbar-height, 70px) + 12px) calc(var(--md-sheet-footer-height, 28px) + 16px);
  }
  :global(.md-mobile-sheet-footer.reader-font-search-wrap) {
    padding: 10px 14px max(14px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
  .reader-font-search { min-height: 38px; padding-left: 12px; }
  .reader-font-search input { min-height: 38px; font-size: 12.5px; }
  .reader-font-clear { width: 36px; height: 36px; }
  .reader-settings-card {
    margin-bottom: 12px;
    border-radius: 18px;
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
}
@media (prefers-reduced-motion: reduce) {
  .reader-settings-scroll,
  .reader-settings-availability { transition: none; }
}
</style>
