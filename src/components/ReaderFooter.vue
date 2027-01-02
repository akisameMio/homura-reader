<template>
  <footer
    v-if="reader.currentBook"
    v-show="ui.readerChromeEngaged"
    class="md-reader-footer"
    :class="{ 'is-vertical': isVerticalTrack, 'is-rtl': isRtlTrack, 'is-manga': isMangaBook, 'is-bar-active': barActive }"
    :aria-label="t('阅读进度')"
    :style="{ '--reader-footer-progress': `${progress}%` }"
    @pointerdown.stop
    @touchstart.stop
    @click.stop
  >
    <div class="md-reader-footer-row" :class="{ 'is-scrubbing': scrubbing || hoveredTick !== null, 'is-yielded': barActive }">
      <div class="md-reader-footer-side is-start">
        <MdTooltip
          v-if="displayPreviousPageNumber"
          :label="t('回到上次位置，第 {0} 页', { 0: displayPreviousPageNumber })"
          placement="top"
          :disabled="!previousPageNumber || barActive"
        >
          <button
            type="button"
            class="md-reader-footer-history"
            :class="{ 'is-quiet': !ui.readerChromeVisible && !scrubbing, 'is-hidden': !previousPageNumber }"
            :disabled="!previousPageNumber"
            :tabindex="previousPageNumber ? undefined : -1"
            :aria-hidden="!previousPageNumber || undefined"
            :aria-label="t('回到上次位置，第 {0} 页', { 0: displayPreviousPageNumber })"
            @click="previousPageNumber && reader.returnToPreviousLocation()"
          >
            <span class="md-reader-footer-history-icon" aria-hidden="true">
              <MdIcon name="history" :size="16" />
            </span>
            <span>{{ displayPreviousPageNumber }}</span>
          </button>
        </MdTooltip>
      </div>

      <div class="md-reader-footer-pages" :data-page-count-visible="pageCountVisible">
        <div
          v-for="folio in visibleFolios"
          :key="folio.position"
          class="md-reader-footer-folio"
          :class="`is-${folio.position}`"
          :data-reader-folio="folio.position"
        >
          <span class="md-reader-footer-page-label">
            <span>{{ folioCurrentText(folio.pageNumber) }}</span>
            <span
              v-if="showFolioTotalSuffix"
              class="md-reader-footer-page-total"
              :class="{ 'is-open': pageCountVisible }"
              :aria-hidden="!pageCountVisible || undefined"
            >
              <span class="md-reader-footer-page-total-inner">&nbsp;/ {{ total }}</span>
            </span>
          </span>
        </div>
      </div>

      <div class="md-reader-footer-side is-end">
        <MdFadeText
          v-if="reader.currentBook?.type !== 'manga' && displayChapterRemaining > 0"
          class="md-reader-footer-remaining"
          :class="{ 'is-hidden': !showChapterRemaining }"
          :aria-hidden="!showChapterRemaining || undefined"
        >{{ t('本章还剩 {0} 页', { 0: displayChapterRemaining }) }}</MdFadeText>
      </div>
    </div>

    <div class="md-reader-footer-bar" :class="{ 'is-hidden': !barActive }">
      <div
        v-if="!isVerticalTrack"
        class="md-reader-footer-slot md-reader-footer-bar-history-slot"
        :class="{ 'is-open': Boolean(previousPageNumber) }"
      >
        <div class="md-reader-footer-slot-inner">
          <MdTooltip
            v-if="displayPreviousPageNumber"
            :label="t('回到上次位置，第 {0} 页', { 0: displayPreviousPageNumber })"
            placement="top"
            :disabled="!previousPageNumber || !barActive"
          >
            <button
              type="button"
              class="md-reader-footer-history is-bar-history"
              :class="{ 'is-hidden': !previousPageNumber }"
              :disabled="!previousPageNumber"
              :tabindex="previousPageNumber ? undefined : -1"
              :aria-hidden="!previousPageNumber || undefined"
              :aria-label="t('回到上次位置，第 {0} 页', { 0: displayPreviousPageNumber })"
              @click="previousPageNumber && reader.returnToPreviousLocation()"
            >
              <span class="md-reader-footer-history-icon" aria-hidden="true">
                <MdIcon name="history" :size="16" />
              </span>
              <span>{{ displayPreviousPageNumber }}</span>
            </button>
          </MdTooltip>
        </div>
      </div>

      <div
        class="md-reader-footer-track"
        :class="{ 'is-scrubbing': scrubbing, 'is-dragging': dragging, 'is-snapped': touchSnapTickIndex !== null, 'is-hidden': !trackVisible }"
        @pointerenter="onTrackPointerEnter"
        @pointermove="onTrackPointerMove"
        @pointerleave="onTrackPointerLeave"
      >
        <input
          ref="rangeEl"
          class="md-reader-footer-range"
          type="range"
          min="0"
          :max="continuousSingleSection ? 100 : maxIndex"
          step="any"
          :value="rangeValue"
          :dir="isRtlTrack ? 'rtl' : 'ltr'"
          :disabled="maxIndex === 0 && !continuousSingleSection"
          :aria-label="t('阅读进度')"
          :aria-orientation="isVerticalTrack ? 'vertical' : 'horizontal'"
          :aria-valuetext="rangeValueText"
          @input="onInput"
          @change="onRangeChange"
          @touchstart="onRangeTouchStart"
          @contextmenu.prevent
          @pointerdown="onPointerDown"
          @lostpointercapture="onRangeLostPointerCapture"
          @focus="onFocus"
          @blur="onBlur"
          @keydown="onKeydown"
        />
        <span class="md-reader-footer-track-rail" aria-hidden="true"></span>
        <span class="md-reader-footer-track-fill" aria-hidden="true"></span>
        <span
          v-for="tick in chapterTicks"
          :key="tick.pageIndex"
          class="md-reader-footer-tick"
          :class="{ 'is-snap-target': (!dragging && hoveredTickIndex === tick.pageIndex) || touchSnapTickIndex === tick.pageIndex }"
          :style="isVerticalTrack ? { top: `${tick.percent}%` } : { left: `${isRtlTrack ? 100 - tick.percent : tick.percent}%` }"
          aria-hidden="true"
        ></span>
        <span class="md-reader-footer-thumb" aria-hidden="true"></span>
        <Transition
          enter-active-class="md-fade-enter-active"
          enter-from-class="opacity-0"
          enter-to-class="opacity-100"
          leave-active-class="md-fade-leave-active"
          leave-from-class="opacity-100"
          leave-to-class="opacity-0"
        >
          <div
            v-if="bubbleVisible"
            class="md-reader-footer-bubble"
            :style="{ '--reader-footer-bubble-progress': `${bubbleProgress}%` }"
            aria-hidden="true"
          >
            <MdFadeText v-if="bubbleParentTitle" tag="p" class="md-reader-footer-bubble-parent">{{ bubbleParentTitle }}</MdFadeText>
            <MdFadeText tag="p" class="md-reader-footer-bubble-title">{{ bubbleChapterTitle }}</MdFadeText>
            <p class="md-reader-footer-bubble-page">{{ bubblePageLabel }}</p>
          </div>
        </Transition>
      </div>

      <div
        v-if="!isVerticalTrack && reader.currentBook?.type !== 'manga'"
        class="md-reader-footer-meta"
        :class="{ 'is-open': showChapterRemaining }"
      >
        <div
          class="md-reader-footer-slot md-reader-footer-meta-remaining-slot"
          :class="{ 'is-open': showChapterRemaining }"
          :aria-hidden="!showChapterRemaining || undefined"
        >
          <div class="md-reader-footer-slot-inner">
            <span v-if="displayChapterRemaining > 0" class="md-reader-footer-meta-remaining">{{ t('本章还剩 {0} 页', { 0: displayChapterRemaining }) }}</span>
          </div>
        </div>
      </div>
    </div>
  </footer>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 阅读器底栏
   ----------------------------------------------------------------------------
   常驻在翻页舞台内部的纸书页脚：左侧回跳历史、按纸页对齐的页码、右侧本章剩余；
   底部一条通栏滑条，拖动时只更新气泡预览，松手才交给 store 翻页，
   避免一路 pointermove 都触发图片解码和双缓冲重渲染。
   ========================================================================== */

import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useThemeStore } from '../stores/theme.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useUiStore } from '../stores/ui.ts';
import { useViewport } from '../composables/useViewport.ts';
import { isAndroid } from '../services/platform.ts';
import { COVER_SLIDE } from '../services/pageTurnGeometry.ts';
import { prefersReducedMotion } from '../services/spring.ts';
import {
  findChapterTickAtX,
  resolveChapterTicks,
  resolveOutlineBubbleContext,
  resolveReaderFolios,
  resolveTouchChapterSnap,
  type OutlineContextEntry,
  type ReaderChapterTick,
  type ReaderOutlineTickCandidate
} from '../services/readerLayout.ts';
import MdIcon from './MdIcon.vue';
import MdTooltip from './MdTooltip.vue';
import type { ReaderPage } from '../types.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdFadeText from './MdFadeText.vue';

const { t } = useI18n();

const reader = useReaderStore();
const theme = useThemeStore();
const tts = useTtsStore();
const ui = useUiStore();
const { isCompact } = useViewport();
const rangeEl = shallowRef<HTMLInputElement | null>(null);
const trackSizePx = ref(600);
const scrubbing = ref(false);
const dragging = ref(false);
const trackVisible = ref(true);
const trackHovered = ref(false);
const pageCountVisible = ref(false);
const keyboardFocus = ref(false);
const hoveredTickIndex = ref<number | null>(null);
const touchSnapTickIndex = ref<number | null>(null);
const touchWeightedProgress = ref<number | null>(null);
const verticalRatio = ref<number | null>(null);
const seeking = computed(() => scrubbing.value || keyboardFocus.value);
const pointerActive = ref(false);
watch(pointerActive, active => { reader.progressPointerActive = active; }, { flush: 'sync' });
let activePointerId: number | null = null;
let pointerStartX = 0;
let pointerStartY = 0;
let mouseSnapTarget: number | null = null;
let lastHapticIndex = -1;
let touchPointerActive = false;
let touchHoldPending = false;
let touchScrubActive = false;
let touchHoldTimer: ReturnType<typeof setTimeout> | null = null;
let revealChangeTimer: ReturnType<typeof setTimeout> | null = null;
let ignoreRevealChange = false;

const total = computed(() => reader.activePages.length);
const maxIndex = computed(() => Math.max(0, total.value - 1));
// 原生 range 走连续值，手柄跟手移动；页码预览和真正落点再取最近页。
const sliderValue = ref(reader.currentIndex);
const previewIndex = computed(() => Math.max(0, Math.min(maxIndex.value, Math.round(sliderValue.value))));
let pageCountTimer: ReturnType<typeof setTimeout> | null = null;
let pageCountShowTimer: ReturnType<typeof setTimeout> | null = null;
let pageCountRaf: number | null = null;
let lastSilentRemap = reader.silentRemapCount;

function clearPageCountTimers() {
  if (pageCountShowTimer) {
    clearTimeout(pageCountShowTimer);
    pageCountShowTimer = null;
  }
  if (pageCountTimer) {
    clearTimeout(pageCountTimer);
    pageCountTimer = null;
  }
  if (pageCountRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(pageCountRaf);
    pageCountRaf = null;
  }
}

function pageCountRevealDelayMs() {
  if (prefersReducedMotion() || theme.transitionStyle === 'none' || isVerticalTrack.value) return 0;
  if (theme.transitionStyle === 'slide' || theme.transitionStyle === 'push' || theme.transitionStyle === 'curl') {
    return isCompact.value || isAndroid ? COVER_SLIDE.mobile.duration : COVER_SLIDE.desktop.duration;
  }
  return 200;
}

const isVerticalTrack = computed(() => reader.layoutConfig.direction === 'vertical');
const isRtlTrack = computed(() => reader.layoutConfig.direction === 'rtl');
const isMangaBook = computed(() => reader.currentBook?.type === 'manga');
const barActive = computed(() => !isVerticalTrack.value && trackVisible.value);
const isContinuousVertical = computed(() => isVerticalTrack.value
  && typeof reader.webtoonScrollRatio === 'number'
  && typeof reader.jumpToWebtoonRatio === 'function');
const continuousSingleSection = computed(() => isContinuousVertical.value && total.value === 1);
const isNovelPaginating = computed(() => reader.paginationPending
  && reader.currentBook?.type !== 'manga'
  && !isVerticalTrack.value);

// 增量分页未完成时按全书字符权重计算稳定进度与章节刻度，避免未测章节占位导致滑条左右横跳。
const chapterCharPrefix = computed(() => {
  const chapters = reader.currentBook?.chapters;
  if (!chapters?.length || reader.currentBook?.type === 'manga') return null;
  const prefix = new Array<number>(chapters.length + 1);
  prefix[0] = 0;
  for (let i = 0; i < chapters.length; i++) {
    const len = chapters[i]?.htmlContent?.length || 0;
    prefix[i + 1] = prefix[i] + Math.max(1, len);
  }
  return prefix;
});

const chapterPageRanges = computed(() => {
  const ranges = new Map<number, { start: number; end: number }>();
  reader.activePages.forEach(({ chapterIndex }, index) => {
    if (chapterIndex === undefined) return;
    const range = ranges.get(chapterIndex);
    if (range) range.end = index;
    else ranges.set(chapterIndex, { start: index, end: index });
  });
  return ranges;
});

function estimateNovelProgress(pageIndex: number): number | null {
  if (!isNovelPaginating.value) return null;
  const prefix = chapterCharPrefix.value;
  const pages = reader.activePages;
  if (!prefix || !pages.length) return null;
  const totalWeight = prefix[prefix.length - 1];
  if (!totalWeight) return null;
  const idx = Math.min(pageIndex, pages.length - 1);
  const chapter = pages[idx]?.chapterIndex;
  if (typeof chapter !== 'number' || chapter < 0 || chapter >= prefix.length - 1) return null;
  const range = chapterPageRanges.value.get(chapter);
  if (!range) return null;
  const inChapter = (idx - range.start) / (range.end - range.start + 1);
  const weight = prefix[chapter] + inChapter * (prefix[chapter + 1] - prefix[chapter]);
  return Math.min(100, Math.max(0, (weight / totalWeight) * 100));
}

const stableNovelProgress = computed(() => estimateNovelProgress(reader.currentIndex));

// 当前实际可见的页：双页取整屏，条漫只取滚动到的那一页。
const visiblePages = computed<ReaderPage[]>(() => {
  const pages = reader.activePages;
  if (!pages.length) return [];
  if (reader.layoutConfig.direction === 'vertical') {
    const page = pages[Math.min(reader.currentIndex, pages.length - 1)];
    return page ? [page] : [];
  }
  return reader.getSpreadPair(reader.currentIndex);
});

const visibleFolios = computed(() => {
  if (isNovelPaginating.value && stableNovelProgress.value !== null) {
    return [{ pageNumber: Math.round(stableNovelProgress.value), position: 'center' as const }];
  }
  return resolveReaderFolios(visiblePages.value, {
    rtl: reader.layoutConfig.direction === 'rtl',
    singleOnRight: reader.layoutConfig.direction !== 'vertical' && reader.effectiveDouble && reader.currentBook?.type !== 'manga',
    startIndex: Math.max(0, reader.activePages.indexOf(visiblePages.value[0]!))
  });
});

const showFolioTotalSuffix = computed(() => !(isNovelPaginating.value && stableNovelProgress.value !== null) && total.value > 0);

function folioCurrentText(pageNumber: number) {
  if (isNovelPaginating.value && stableNovelProgress.value !== null) return `${pageNumber}%`;
  return String(pageNumber);
}

function isSplitContinuationChapter(bookChapters: Array<{ splitContinuation?: boolean; sourceChapterIndex?: number }>, chapterIdx: number, prevIdx: number) {
  const curr = bookChapters[chapterIdx];
  if (curr?.splitContinuation) return true;
  const prev = prevIdx >= 0 ? bookChapters[prevIdx] : undefined;
  return prev?.sourceChapterIndex !== undefined
    && curr?.sourceChapterIndex !== undefined
    && curr.sourceChapterIndex === prev.sourceChapterIndex;
}

const chapterRemaining = computed(() => {
  const pages = reader.activePages;
  if (!pages.length) return 0;
  const bookChapters = reader.currentBook?.chapters || [];
  const start = Math.min(reader.currentIndex, pages.length - 1);
  let currChapter = pages[start]?.chapterIndex;
  let last = start;
  while (last + 1 < pages.length) {
    const nextChapter = pages[last + 1]?.chapterIndex;
    if (nextChapter === currChapter || (typeof nextChapter === 'number' && typeof currChapter === 'number' && isSplitContinuationChapter(bookChapters, nextChapter, currChapter))) {
      currChapter = nextChapter;
      last += 1;
    } else {
      break;
    }
  }
  const end = visiblePages.value.reduce((max, page) => {
    const index = pages.indexOf(page);
    return index > max ? index : max;
  }, start);
  return Math.max(0, last - end);
});

const showChapterRemaining = computed(() => reader.currentBook?.type !== 'manga' && chapterRemaining.value > 0);
const displayChapterRemaining = ref(showChapterRemaining.value ? chapterRemaining.value : 0);
watch([showChapterRemaining, chapterRemaining], ([show, remaining]) => {
  if (show && remaining > 0) displayChapterRemaining.value = remaining;
}, { immediate: true, flush: 'sync' });

const returnLocationVisible = ref(false);
watch(() => reader.previousLocation?.expiresAt, (expiresAt, _, onCleanup) => {
  const remaining = expiresAt === undefined ? 0 : expiresAt - Date.now();
  returnLocationVisible.value = remaining > 0;
  if (remaining <= 0) return;
  const timer = setTimeout(() => { returnLocationVisible.value = false; }, remaining);
  onCleanup(() => clearTimeout(timer));
}, { immediate: true });

const previousPageNumber = computed<number | null>(() => {
  if (!returnLocationVisible.value || !reader.canReturnToPreviousLocation) return null;
  const pageNumber = Number(reader.previousLocation?.pageNumber);
  return Number.isFinite(pageNumber) && pageNumber > 0 ? pageNumber : null;
});
const displayPreviousPageNumber = ref<number | null>(previousPageNumber.value);
watch(previousPageNumber, value => {
  if (value !== null) displayPreviousPageNumber.value = value;
}, { immediate: true, flush: 'sync' });

const progress = computed(() => {
  if (verticalRatio.value !== null) return Math.min(100, Math.max(0, verticalRatio.value * 100));
  if (touchWeightedProgress.value !== null) return touchWeightedProgress.value;
  if (isContinuousVertical.value) return Math.min(100, Math.max(0, (reader.webtoonScrollRatio ?? 0) * 100));
  if (!seeking.value && stableNovelProgress.value !== null) return stableNovelProgress.value;
  if (!maxIndex.value) return 0;
  return Math.min(100, Math.max(0, (sliderValue.value / maxIndex.value) * 100));
});
const rangeValue = computed(() => continuousSingleSection.value ? progress.value : sliderValue.value);

const bookOutlineEntries = computed<OutlineContextEntry[]>(() => {
  const book = reader.currentBook;
  if (!book) return [];
  if (book.format === 'epub' && book.type !== 'manga' && Array.isArray(book.epubOutline) && book.epubOutline.length) {
    return book.epubOutline.map(entry => ({
      title: entry.title,
      depth: entry.depth,
      chapterIndex: entry.chapterIndex,
      fragment: entry.fragment
    }));
  }
  if (Array.isArray(book.chmOutline) && book.chmOutline.length) {
    return book.chmOutline.map(entry => ({
      title: entry.title,
      depth: entry.depth,
      chapterIndex: entry.chapterIndex,
      fragment: entry.fragment
    }));
  }
  if (book.format === 'pdf') {
    void reader.pdfOutlineRevision;
    if (Array.isArray(book.outline) && book.outline.length) {
      return book.outline.map(entry => ({
        title: entry.title,
        depth: entry.depth,
        pageIndex: entry.page != null ? Math.max(0, entry.page - 1) : null
      }));
    }
  }
  if (book.format === 'epub' && book.type === 'manga' && Array.isArray(book.toc) && book.toc.length) {
    return book.toc.map(entry => ({
      title: entry.title,
      depth: entry.depth,
      pageIndex: entry.pageIndex
    }));
  }
  return [];
});

function resolveOutlineEntryPageIndex(entry: OutlineContextEntry, pages: readonly ReaderPage[]): number | null {
  if (typeof entry.pageIndex === 'number' && entry.pageIndex >= 0 && entry.pageIndex < pages.length) {
    return entry.pageIndex;
  }
  if (typeof entry.chapterIndex === 'number') {
    const range = chapterPageRanges.value.get(entry.chapterIndex);
    if (!range) return null;
    if (entry.fragment) {
      for (let idx = range.start; idx <= range.end; idx++) {
        const anchors = pages[idx]?.anchorIds;
        if (Array.isArray(anchors) && anchors.includes(entry.fragment)) return idx;
      }
    }
    return range.start;
  }
  return null;
}

const chapterTicks = computed<ReaderChapterTick[]>(() => {
  const pages = reader.activePages;
  const bookChapters = reader.currentBook?.chapters || [];
  if (reader.currentBook?.type === 'manga') return [];
  const weightedMode = (!seeking.value || touchWeightedProgress.value !== null)
    && isNovelPaginating.value
    && Boolean(chapterCharPrefix.value);

  const outlineEntries = bookOutlineEntries.value;
  const outlineCandidates: ReaderOutlineTickCandidate[] = [];
  const flatCandidates: ReaderChapterTick[] = [];

  if (weightedMode && chapterCharPrefix.value) {
    const prefix = chapterCharPrefix.value;
    const totalWeight = prefix[prefix.length - 1];
    if (!totalWeight || prefix.length < 4) return [];
    if (outlineEntries.length) {
      for (const entry of outlineEntries) {
        const pageIndex = resolveOutlineEntryPageIndex(entry, pages);
        const pct = pageIndex !== null && typeof entry.chapterIndex === 'number' && entry.chapterIndex >= 0 && entry.chapterIndex < prefix.length - 1
          ? (prefix[entry.chapterIndex]! / totalWeight) * 100
          : null;
        outlineCandidates.push({ title: entry.title, depth: entry.depth, pageIndex, percent: pct });
      }
    } else {
      for (let i = 1; i < prefix.length - 1; i++) {
        if (isSplitContinuationChapter(bookChapters, i, i - 1)) continue;
        const pageIndex = chapterPageRanges.value.get(i)?.start;
        if (pageIndex === undefined) continue;
        flatCandidates.push({ percent: (prefix[i]! / totalWeight) * 100, pageIndex });
      }
    }
    return resolveChapterTicks(outlineCandidates, flatCandidates, { trackSizePx: trackSizePx.value });
  }

  const max = maxIndex.value;
  if (max <= 0 || pages.length < 3) return [];
  const sectionRatios = isVerticalTrack.value
    && Array.isArray(reader.webtoonSectionRatios)
    && reader.webtoonSectionRatios.length === pages.length
    ? reader.webtoonSectionRatios
    : null;

  if (outlineEntries.length) {
    for (const entry of outlineEntries) {
      const pageIndex = resolveOutlineEntryPageIndex(entry, pages);
      const pct = pageIndex !== null
        ? (sectionRatios ? sectionRatios[pageIndex]! * 100 : (pageIndex / max) * 100)
        : null;
      outlineCandidates.push({ title: entry.title, depth: entry.depth, pageIndex, percent: pct });
    }
  } else {
    let prevChapter = pages[0]?.chapterIndex;
    for (let i = 1; i < pages.length; i++) {
      const chapter = pages[i]?.chapterIndex;
      if (chapter === undefined || chapter === prevChapter) continue;
      const isCont = typeof prevChapter === 'number' && isSplitContinuationChapter(bookChapters, chapter, prevChapter);
      prevChapter = chapter;
      if (isCont) continue;
      const pct = sectionRatios ? sectionRatios[i]! * 100 : (i / max) * 100;
      flatCandidates.push({ percent: pct, pageIndex: i });
    }
  }

  return resolveChapterTicks(outlineCandidates, flatCandidates, { trackSizePx: trackSizePx.value });
});

const previewPage = computed(() => reader.activePages[previewIndex.value]);
const previewPageNumber = computed(() => pageNumberFor(previewPage.value, previewIndex.value));
const previewChapterTitle = computed(() => chapterTitleFor(previewPage.value));
const previewNovelProgress = computed(() => estimateNovelProgress(previewIndex.value));
const rangeValueText = computed(() => {
  const percent = isContinuousVertical.value ? progress.value : previewNovelProgress.value;
  if (percent !== null) return `${previewChapterTitle.value} · ${Math.round(percent)}%`;
  return t('{0}，第 {1} 页', { 0: previewChapterTitle.value, 1: previewPageNumber.value });
});
const hoveredTick = computed<ReaderChapterTick | null>(() => {
  if (seeking.value || !trackHovered.value || hoveredTickIndex.value === null) return null;
  return chapterTicks.value.find(tick => tick.pageIndex === hoveredTickIndex.value) ?? null;
});
const bubbleVisible = computed(() => seeking.value || hoveredTick.value !== null);
const bubbleTargetIndex = computed(() => hoveredTick.value ? hoveredTick.value.pageIndex : previewIndex.value);
const bubbleTargetPage = computed(() => reader.activePages[bubbleTargetIndex.value]);
const bubbleTargetPageNumber = computed(() => pageNumberFor(bubbleTargetPage.value, bubbleTargetIndex.value));
const bubbleContext = computed(() => {
  if (hoveredTick.value?.label) {
    return {
      parentTitle: hoveredTick.value.parentLabel ?? null,
      chapterTitle: hoveredTick.value.label
    };
  }
  return resolveOutlineBubbleContext(bookOutlineEntries.value, {
    pageIndex: bubbleTargetIndex.value,
    chapterIndex: bubbleTargetPage.value?.chapterIndex,
    anchorIds: bubbleTargetPage.value?.anchorIds,
    fallbackTitle: rawChapterTitleFor(bubbleTargetPage.value),
    bookTitle: reader.currentBook?.title
  });
});
const bubbleParentTitle = computed(() => bubbleContext.value.parentTitle);
const bubbleChapterTitle = computed(() => bubbleContext.value.chapterTitle);
const bubbleProgress = computed(() => hoveredTick.value ? hoveredTick.value.percent : progress.value);
const bubbleNovelProgress = computed(() => hoveredTick.value ? (isNovelPaginating.value ? hoveredTick.value.percent : null) : previewNovelProgress.value);
const bubblePageLabel = computed(() => {
  if (bubbleNovelProgress.value !== null) {
    return `${Math.round(bubbleNovelProgress.value)}%`;
  }
  if (total.value > 0) {
    return `${t('第 {0} / {1} 页', { 0: bubbleTargetPageNumber.value, 1: total.value })} · ${Math.round(bubbleProgress.value)}%`;
  }
  return t('第 {0} 页', { 0: bubbleTargetPageNumber.value });
});

watch(() => reader.currentIndex, value => {
  if (!scrubbing.value) sliderValue.value = Math.min(value, maxIndex.value);
  // 后台增量分页引起的页码重映射不弹总页数提示，也不隐藏滑条。
  if (reader.silentRemapCount !== lastSilentRemap) {
    lastSilentRemap = reader.silentRemapCount;
    return;
  }
  if (!ui.readerChromeVisible && !trackHovered.value && !pointerActive.value && !keyboardFocus.value) {
    trackVisible.value = false;
  }
  if (isNovelPaginating.value) return;
  clearPageCountTimers();
  pageCountVisible.value = false;
  const scheduleHide = () => {
    pageCountTimer = setTimeout(() => {
      pageCountVisible.value = false;
      pageCountTimer = null;
    }, 1200);
  };
  const delay = pageCountRevealDelayMs();
  if (delay <= 0 && typeof requestAnimationFrame === 'function') {
    pageCountRaf = requestAnimationFrame(() => {
      pageCountRaf = null;
      pageCountVisible.value = true;
      scheduleHide();
    });
  } else {
    pageCountShowTimer = setTimeout(() => {
      pageCountShowTimer = null;
      pageCountVisible.value = true;
      scheduleHide();
    }, delay);
  }
});

watch(() => ui.readerChromeVisible, visible => {
  if (visible) trackVisible.value = true;
  else if (!pointerActive.value && !keyboardFocus.value && !trackHovered.value) trackVisible.value = false;
});

watch(maxIndex, value => {
  if (!scrubbing.value && sliderValue.value > value) sliderValue.value = Math.max(0, value);
});

watch([isVerticalTrack, isRtlTrack], () => {
  abortPointer();
  verticalRatio.value = null;
  hoveredTickIndex.value = null;
});

watch(() => reader.currentBook?.id, () => {
  abortPointer();
  verticalRatio.value = null;
  scrubbing.value = false;
  dragging.value = false;
  trackVisible.value = true;
  trackHovered.value = false;
  pageCountVisible.value = false;
  clearPageCountTimers();
  hoveredTickIndex.value = null;
  sliderValue.value = Math.min(reader.currentIndex, maxIndex.value);
  displayPreviousPageNumber.value = previousPageNumber.value;
  displayChapterRemaining.value = showChapterRemaining.value ? chapterRemaining.value : 0;
});

function pageNumberFor(page: ReaderPage | undefined, index: number) {
  const pageNumber = Number(page?.pageNumber);
  if (Number.isFinite(pageNumber) && pageNumber > 0) return pageNumber;
  return index + 1;
}

function rawChapterTitleFor(page: ReaderPage | undefined) {
  const explicit = String(page?.chapterTitle || '').trim();
  if (explicit) return explicit;
  const chapters = reader.currentBook?.chapters;
  const chapterIndex = page?.chapterIndex;
  if (chapters && Number.isInteger(chapterIndex)) {
    const title = String(chapters[chapterIndex as number]?.title || '').trim();
    if (title) return title;
  }
  return '';
}

function chapterTitleFor(page: ReaderPage | undefined) {
  return rawChapterTitleFor(page) || reader.currentBook?.title || '';
}

function clampSliderValue(value: number) {
  return Math.max(0, Math.min(maxIndex.value, Number.isFinite(value) ? value : 0));
}

function onInput(event: Event) {
  if (pointerActive.value) return;
  if (ignoreRevealChange) {
    sliderValue.value = reader.currentIndex;
    return;
  }
  const value = Number((event.target as HTMLInputElement).value);
  if (continuousSingleSection.value) verticalRatio.value = value / 100;
  else sliderValue.value = clampSliderValue(value);
}

function vibrateAndroid(ms: number) {
  if (!isAndroid) return;
  try { navigator.vibrate?.(ms); } catch (err) {}
}

function triggerPageHaptic() {
  if (!pointerActive.value || !isAndroid || previewIndex.value === lastHapticIndex) return;
  lastHapticIndex = previewIndex.value;
  vibrateAndroid(8);
}

function triggerChapterSnapHaptic() {
  lastHapticIndex = previewIndex.value;
  vibrateAndroid(18);
}

function releaseTouchPointerCapture(pointerId: number | null) {
  if (pointerId === null) return;
  try {
    if (rangeEl.value?.hasPointerCapture?.(pointerId)) {
      rangeEl.value.releasePointerCapture(pointerId);
    }
  } catch (err) {}
}

function onRangeTouchStart(event: TouchEvent) {
  // 阻止安卓 WebView 把原生 range 长按当成文本选择或滑块拦截并触发 pointercancel。
  if (event.touches.length === 1) event.preventDefault();
}

// 松手 / 键盘 change 只提交一次；重复调用时 currentIndex 已相等，直接跳过。
function commit() {
  const target = previewIndex.value;
  if (target !== reader.currentIndex) {
    if (tts.isActive && tts.bookId === reader.currentBook?.id && !tts.followPaused) {
      tts.setFollowPaused(true);
    }
    reader.jumpToPage(target);
  }
  sliderValue.value = reader.currentIndex;
}

function trackAxisBounds() {
  const bounds = rangeEl.value?.getBoundingClientRect();
  if (!bounds) return null;
  if (isVerticalTrack.value) {
    return bounds.height > 0 ? { start: bounds.top, size: bounds.height } : null;
  }
  return bounds.width > 0 ? { start: bounds.left, size: bounds.width } : null;
}

function pointerAxisCoord(event: { clientX: number; clientY: number }) {
  return isVerticalTrack.value ? event.clientY : event.clientX;
}

function logicalAxisCoord(axisCoord: number, axis: { start: number; size: number }) {
  return isRtlTrack.value ? (axis.start + axis.size - (axisCoord - axis.start)) : axisCoord;
}

function axisRatioFromCoord(axisCoord: number, axis: { start: number; size: number }) {
  const raw = Math.min(1, Math.max(0, (axisCoord - axis.start) / axis.size));
  return isRtlTrack.value ? 1 - raw : raw;
}

function findChapterTickAtAxis(axisCoord: number) {
  const axis = trackAxisBounds();
  if (!axis) return null;
  return findChapterTickAtX(chapterTicks.value, logicalAxisCoord(axisCoord, axis), axis.start, axis.size);
}

function updateHoveredTick(axisCoord: number) {
  hoveredTickIndex.value = findChapterTickAtAxis(axisCoord)?.pageIndex ?? null;
}

function onPointerDown(event: PointerEvent) {
  const isTouch = event.pointerType === 'touch';
  if (!isTouch && event.button !== 0) return;
  if (isTouch && event.isPrimary === false) return;
  if (pointerActive.value && activePointerId !== null && event.pointerId !== activePointerId) return;
  if (isTouch && !trackVisible.value) {
    trackVisible.value = true;
    ignoreRevealChange = true;
    if (revealChangeTimer) clearTimeout(revealChangeTimer);
    revealChangeTimer = setTimeout(() => {
      ignoreRevealChange = false;
      revealChangeTimer = null;
    }, 300);
    event.preventDefault();
    return;
  }
  trackVisible.value = true;
  activePointerId = event.pointerId;
  pointerStartX = event.clientX;
  pointerStartY = event.clientY;
  lastHapticIndex = previewIndex.value;
  pointerActive.value = true;
  if (isTouch) {
    mouseSnapTarget = null;
    hoveredTickIndex.value = null;
    touchSnapTickIndex.value = null;
    event.preventDefault();
    try { rangeEl.value?.setPointerCapture?.(event.pointerId); } catch (err) {}
    touchPointerActive = true;
    touchHoldPending = true;
    touchScrubActive = false;
    if (touchHoldTimer) clearTimeout(touchHoldTimer);
    touchHoldTimer = setTimeout(() => {
      touchHoldTimer = null;
      if (!pointerActive.value || !touchHoldPending) return;
      touchHoldPending = false;
      touchScrubActive = true;
      if (isNovelPaginating.value && chapterCharPrefix.value) touchWeightedProgress.value = progress.value;
      scrubbing.value = true;
      ui.pinChrome();
      applyTouchSliderAt(isVerticalTrack.value ? pointerStartY : pointerStartX, true);
    }, 350);
    return;
  }
  // 鼠标 / 精确指针在横竖模式下均阻止原生 range 抢占拖动，统一由 window pointermove 连续驱动。
  event.preventDefault();
  // 先用当前显示的刻度做命中判定，避免开启 scrubbing 后增量分页切换刻度坐标系。
  const axisCoord = pointerAxisCoord(event);
  const snappedTick = findChapterTickAtAxis(axisCoord);
  mouseSnapTarget = snappedTick ? snappedTick.pageIndex : null;
  hoveredTickIndex.value = mouseSnapTarget;
  if (mouseSnapTarget !== null) {
    sliderValue.value = mouseSnapTarget;
    if (isContinuousVertical.value && snappedTick) verticalRatio.value = snappedTick.percent / 100;
  } else {
    setSliderFromPointer(axisCoord);
  }
  scrubbing.value = true;
  dragging.value = false;
  ui.pinChrome();
  // 这里不能对 input 调 setPointerCapture：WebKit 给 range 捕获指针后原生拖动会完全失效
  // （webkit.org/b/219636），改为在 window 上收尾。
}

function onTrackPointerEnter(event: PointerEvent) {
  if (event.pointerType === 'mouse' && canHoverTrack()) {
    trackHovered.value = true;
    trackVisible.value = true;
    if (!pointerActive.value) updateHoveredTick(pointerAxisCoord(event));
  }
}

function onTrackPointerMove(event: PointerEvent) {
  if (event.pointerType !== 'mouse' || !canHoverTrack()) return;
  if (pointerActive.value) {
    if (dragging.value) hoveredTickIndex.value = null;
    return;
  }
  updateHoveredTick(pointerAxisCoord(event));
}

function onTrackPointerLeave(event: PointerEvent) {
  if (event.pointerType === 'mouse' && canHoverTrack()) {
    trackHovered.value = false;
    hoveredTickIndex.value = null;
    if (!pointerActive.value && !keyboardFocus.value && !ui.readerChromeVisible) {
      trackVisible.value = false;
    }
  }
}

function canHoverTrack() {
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

function onPointerMove(event: PointerEvent) {
  if (touchPointerActive && event.pointerId === activePointerId) {
    if (touchHoldPending) {
      if (Math.hypot(event.clientX - pointerStartX, event.clientY - pointerStartY) >= 12) {
        endPointer(false);
      }
      return;
    }
    if (touchScrubActive) {
      const axisCoord = pointerAxisCoord(event);
      const startAxis = isVerticalTrack.value ? pointerStartY : pointerStartX;
      if (!dragging.value && Math.abs(axisCoord - startAxis) >= 3) {
        dragging.value = true;
      }
      applyTouchSliderAt(axisCoord);
    }
    return;
  }
  if (!pointerActive.value || event.pointerId !== activePointerId) return;
  if (event.pointerType === 'mouse' && typeof event.buttons === 'number' && (event.buttons & 1) === 0) {
    endPointer(true);
    return;
  }
  const axisCoord = pointerAxisCoord(event);
  if (!dragging.value) {
    if (Math.hypot(event.clientX - pointerStartX, event.clientY - pointerStartY) < 3) return;
    dragging.value = true;
    hoveredTickIndex.value = null;
    mouseSnapTarget = null;
  }
  setSliderFromPointer(axisCoord);
}

function pageValueFromWeightedProgress(ratio: number) {
  const prefix = chapterCharPrefix.value;
  if (!prefix || ratio >= 1) return ratio * maxIndex.value;
  const weight = ratio * prefix[prefix.length - 1];
  const end = prefix.findIndex(chapterEnd => chapterEnd > weight);
  const range = chapterPageRanges.value.get(end - 1);
  if (!range) return ratio * maxIndex.value;
  const inChapter = (weight - prefix[end - 1]) / (prefix[end] - prefix[end - 1]);
  return Math.min(range.end, range.start + inChapter * (range.end - range.start + 1));
}

function pageIndexFromVerticalRatio(ratio: number) {
  if (reader.webtoonIndexAtRatio) return reader.webtoonIndexAtRatio(ratio);
  const ratios = reader.webtoonSectionRatios;
  if (Array.isArray(ratios) && ratios.length === total.value && total.value > 0) {
    let idx = 0;
    for (let i = 1; i < ratios.length; i++) {
      if (ratios[i] <= ratio + 1e-4) idx = i;
      else break;
    }
    return idx;
  }
  return Math.max(0, Math.min(maxIndex.value, Math.round(ratio * maxIndex.value)));
}

function applyTouchSliderAt(axisCoord: number, isActivation = false) {
  const axis = trackAxisBounds();
  if (!axis) return;
  const snap = resolveTouchChapterSnap(chapterTicks.value, logicalAxisCoord(axisCoord, axis), axis.start, axis.size, touchSnapTickIndex.value);
  if (snap.snappedTick) {
    touchSnapTickIndex.value = snap.snappedTick.pageIndex;
    sliderValue.value = clampSliderValue(snap.snappedTick.pageIndex);
    if (isContinuousVertical.value) verticalRatio.value = snap.snappedTick.percent / 100;
    else if (touchWeightedProgress.value !== null) touchWeightedProgress.value = snap.snappedTick.percent;
    if (snap.newlySnapped) triggerChapterSnapHaptic();
    return;
  }
  touchSnapTickIndex.value = null;
  const ratio = axisRatioFromCoord(axisCoord, axis);
  if (isContinuousVertical.value) {
    verticalRatio.value = ratio;
    sliderValue.value = pageIndexFromVerticalRatio(ratio);
  } else if (touchWeightedProgress.value !== null) {
    touchWeightedProgress.value = ratio * 100;
    sliderValue.value = clampSliderValue(pageValueFromWeightedProgress(ratio));
  } else {
    sliderValue.value = clampSliderValue(ratio * maxIndex.value);
  }
  if (isActivation) {
    lastHapticIndex = previewIndex.value;
    vibrateAndroid(12);
  } else {
    triggerPageHaptic();
  }
}

function setSliderFromPointer(axisCoord: number) {
  const axis = trackAxisBounds();
  if (!axis) return;
  const ratio = axisRatioFromCoord(axisCoord, axis);
  if (isContinuousVertical.value) {
    verticalRatio.value = ratio;
    sliderValue.value = pageIndexFromVerticalRatio(ratio);
  } else {
    sliderValue.value = clampSliderValue(ratio * maxIndex.value);
  }
  triggerPageHaptic();
}

function endPointer(commitValue: boolean) {
  if (!pointerActive.value) return;
  const shouldCommit = commitValue && (!touchPointerActive || touchScrubActive);
  const wasScrubbing = scrubbing.value;
  const pid = activePointerId;
  const wasTouch = touchPointerActive;
  const snappedPage = touchPointerActive ? touchSnapTickIndex.value : mouseSnapTarget;
  const targetVerticalRatio = verticalRatio.value;
  if (touchHoldTimer) clearTimeout(touchHoldTimer);
  touchHoldTimer = null;
  pointerActive.value = false;
  activePointerId = null;
  mouseSnapTarget = null;
  touchSnapTickIndex.value = null;
  touchWeightedProgress.value = null;
  verticalRatio.value = null;
  touchPointerActive = false;
  touchHoldPending = false;
  touchScrubActive = false;
  if (wasTouch) releaseTouchPointerCapture(pid);
  scrubbing.value = false;
  dragging.value = false;
  if (shouldCommit) {
    if (isContinuousVertical.value && targetVerticalRatio !== null) {
      if (snappedPage === null) reader.jumpToWebtoonRatio(targetVerticalRatio);
      else reader.jumpToPage(snappedPage);
      sliderValue.value = reader.currentIndex;
    } else {
      commit();
    }
  } else {
    sliderValue.value = reader.currentIndex;
  }
  if (rangeEl.value) rangeEl.value.value = String(rangeValue.value);
  rangeEl.value?.blur();
  if (wasScrubbing) ui.unpinChrome();
}

function onWindowPointerUp(event: PointerEvent) {
  if (activePointerId !== null && event.pointerId !== activePointerId) return;
  endPointer(true);
}

function onWindowPointerCancel(event: PointerEvent) {
  if (activePointerId !== null && event.pointerId !== activePointerId) return;
  endPointer(false);
}

function onRangeLostPointerCapture(event: PointerEvent) {
  if (touchPointerActive && event.pointerId === activePointerId) endPointer(false);
}

// 指针在滑条外松开时 window 上的 pointerup 负责收尾；个别 WebKit 版本只给 change，这里兜底一次
function onRangeChange() {
  if (touchPointerActive) return;
  if (ignoreRevealChange) {
    ignoreRevealChange = false;
    if (revealChangeTimer) clearTimeout(revealChangeTimer);
    revealChangeTimer = null;
    sliderValue.value = reader.currentIndex;
    return;
  }
  if (pointerActive.value) {
    endPointer(true);
    return;
  }
  if (continuousSingleSection.value && verticalRatio.value !== null) {
    reader.jumpToWebtoonRatio(verticalRatio.value);
    verticalRatio.value = null;
    return;
  }
  commit();
}

function onFocus() {
  trackVisible.value = true;
  // 鼠标拖动的 focus 由 pointer 流程管理，只有键盘 Tab 进入才钉住工具栏
  if (pointerActive.value) return;
  keyboardFocus.value = true;
  ui.pinChrome();
}

function onBlur() {
  keyboardFocus.value = false;
  if (!pointerActive.value) ui.unpinChrome();
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    rangeEl.value?.blur();
    return;
  }

  const prevKey = isVerticalTrack.value ? 'ArrowUp' : 'ArrowDown';
  const nextKey = isVerticalTrack.value ? 'ArrowDown' : 'ArrowUp';
  const leftDelta = isRtlTrack.value ? 1 : -1;
  let target: number | null = null;
  if (event.key === 'ArrowLeft') target = previewIndex.value + leftDelta;
  else if (event.key === 'ArrowRight') target = previewIndex.value - leftDelta;
  else if (event.key === prevKey) target = previewIndex.value - 1;
  else if (event.key === nextKey) target = previewIndex.value + 1;
  else if (event.key === 'Home') target = 0;
  else if (event.key === 'End') target = maxIndex.value;
  else if (event.key === 'PageUp') target = previewIndex.value - Math.max(1, Math.round(maxIndex.value / 10));
  else if (event.key === 'PageDown') target = previewIndex.value + Math.max(1, Math.round(maxIndex.value / 10));
  else return;

  // 不让原生 range 再按 step 改一次值；键盘整页步进由这里统一处理。
  event.preventDefault();
  if (isContinuousVertical.value && (event.key === 'Home' || event.key === 'End')) {
    reader.jumpToWebtoonRatio(event.key === 'Home' ? 0 : 1);
    return;
  }
  if (continuousSingleSection.value) {
    reader.jumpToWebtoonRatio((progress.value + target * 5) / 100);
    return;
  }
  sliderValue.value = clampSliderValue(target);
  commit();
}

function syncTrackSize() {
  const bounds = rangeEl.value?.getBoundingClientRect();
  if (!bounds) return;
  const size = isVerticalTrack.value ? bounds.height : bounds.width;
  if (Number.isFinite(size) && size > 0) trackSizePx.value = size;
}

let trackResizeObserver: ResizeObserver | null = null;
watch([rangeEl, isVerticalTrack], ([el]) => {
  trackResizeObserver?.disconnect();
  trackResizeObserver = null;
  if (!el) return;
  syncTrackSize();
  if (typeof ResizeObserver !== 'undefined') {
    trackResizeObserver = new ResizeObserver(() => syncTrackSize());
    trackResizeObserver.observe(el);
  }
}, { immediate: true });

// 系统级打断（切后台 / 窗口失焦）时兜底复位，避免 chromePinned 被永久钉住
function abortPointer() {
  if (pointerActive.value) endPointer(false);
}
onMounted(() => {
  syncTrackSize();
  window.addEventListener('resize', syncTrackSize);
  window.addEventListener('blur', abortPointer);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('pointercancel', onWindowPointerCancel);
});
onBeforeUnmount(() => {
  abortPointer();
  trackResizeObserver?.disconnect();
  trackResizeObserver = null;
  clearPageCountTimers();
  if (touchHoldTimer) clearTimeout(touchHoldTimer);
  if (revealChangeTimer) clearTimeout(revealChangeTimer);
  window.removeEventListener('resize', syncTrackSize);
  window.removeEventListener('blur', abortPointer);
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onWindowPointerUp);
  window.removeEventListener('pointercancel', onWindowPointerCancel);
});
</script>
