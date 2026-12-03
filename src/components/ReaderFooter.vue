<template>
  <footer
    v-if="reader.currentBook"
    v-show="ui.readerChromeEngaged"
    class="md-reader-footer"
    :aria-label="t('阅读进度')"
    :style="{ '--reader-footer-progress': `${progress}%` }"
    @pointerdown.stop
    @touchstart.stop
    @click.stop
  >
    <div class="md-reader-footer-row" :class="{ 'is-scrubbing': scrubbing }">
      <div class="md-reader-footer-side is-start">
        <button
          v-if="previousPageNumber"
          type="button"
          class="md-reader-footer-history"
          :class="{ 'is-quiet': !ui.readerChromeVisible && !scrubbing }"
          :title="t('回到上次位置（第 {0} 页）', { 0: previousPageNumber })"
          :aria-label="t('回到上次位置，第 {0} 页', { 0: previousPageNumber })"
          @click="reader.returnToPreviousLocation()"
        >
          <span class="md-reader-footer-history-icon" aria-hidden="true">
            <MdIcon name="history" :size="18" />
          </span>
          <span>{{ previousPageNumber }}</span>
        </button>
      </div>

      <div class="md-reader-footer-pages" :data-page-count-visible="pageCountVisible">
        <div
          v-for="folio in visibleFolios"
          :key="folio.position"
          class="md-reader-footer-folio"
          :class="`is-${folio.position}`"
          :data-reader-folio="folio.position"
        >
          <span class="md-reader-footer-page-label">{{ folioLabelText(folio.pageNumber) }}</span>
        </div>
      </div>

      <div class="md-reader-footer-side is-end">
        <span v-if="showChapterRemaining" class="md-reader-footer-remaining">{{ t('本章还剩 {0} 页', { 0: chapterRemaining }) }}</span>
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
        :max="maxIndex"
        step="any"
        :value="sliderValue"
        :disabled="maxIndex === 0"
        :aria-label="t('阅读进度')"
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
        :style="{ left: `${tick.percent}%` }"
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
        <div v-if="seeking" class="md-reader-footer-bubble" aria-hidden="true">
          <p class="md-reader-footer-bubble-title">{{ previewChapterTitle }}</p>
          <p class="md-reader-footer-bubble-page">{{ bubblePageLabel }}</p>
        </div>
      </Transition>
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
import { useUiStore } from '../stores/ui.ts';
import { isAndroid } from '../services/platform.ts';
import { findChapterTickAtX, resolveReaderFolios, resolveTouchChapterSnap, type ReaderChapterTick } from '../services/readerLayout.ts';
import MdIcon from './MdIcon.vue';
import type { ReaderPage } from '../types.ts';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const reader = useReaderStore();
const ui = useUiStore();
const rangeEl = shallowRef<HTMLInputElement | null>(null);
const scrubbing = ref(false);
const dragging = ref(false);
const trackVisible = ref(true);
const trackHovered = ref(false);
const pageCountVisible = ref(false);
const keyboardFocus = ref(false);
const hoveredTickIndex = ref<number | null>(null);
const touchSnapTickIndex = ref<number | null>(null);
const touchWeightedProgress = ref<number | null>(null);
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
let lastSilentRemap = reader.silentRemapCount;

const isNovelPaginating = computed(() => reader.paginationPending
  && reader.currentBook?.type !== 'manga'
  && reader.layoutConfig.direction !== 'vertical');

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

function folioLabelText(pageNumber: number) {
  if (isNovelPaginating.value && stableNovelProgress.value !== null) return `${pageNumber}%`;
  return pageCountVisible.value ? `${pageNumber} / ${total.value}` : String(pageNumber);
}

const chapterRemaining = computed(() => {
  const pages = reader.activePages;
  if (!pages.length) return 0;
  const start = Math.min(reader.currentIndex, pages.length - 1);
  const chapter = pages[start]?.chapterIndex;
  let last = start;
  while (last + 1 < pages.length && pages[last + 1]?.chapterIndex === chapter) last += 1;
  const end = visiblePages.value.reduce((max, page) => {
    const index = pages.indexOf(page);
    return index > max ? index : max;
  }, start);
  return Math.max(0, last - end);
});

const showChapterRemaining = computed(() => reader.currentBook?.type !== 'manga' && chapterRemaining.value > 0);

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

const progress = computed(() => {
  if (touchWeightedProgress.value !== null) return touchWeightedProgress.value;
  if (!seeking.value && stableNovelProgress.value !== null) return stableNovelProgress.value;
  if (!maxIndex.value) return 0;
  return Math.min(100, Math.max(0, (sliderValue.value / maxIndex.value) * 100));
});

const chapterTicks = computed<ReaderChapterTick[]>(() => {
  const pages = reader.activePages;
  // 触屏拖动沿用长按前的字符权重刻度，避免手指下方的章节在起拖时移位。
  if ((!seeking.value || touchWeightedProgress.value !== null) && isNovelPaginating.value && chapterCharPrefix.value) {
    const prefix = chapterCharPrefix.value;
    const totalWeight = prefix[prefix.length - 1];
    if (!totalWeight || prefix.length < 4) return [];
    const ticks: ReaderChapterTick[] = [];
    let lastPercent = -10;
    for (let i = 1; i < prefix.length - 1; i++) {
      const pageIndex = chapterPageRanges.value.get(i)?.start;
      if (pageIndex === undefined) continue;
      const pct = (prefix[i] / totalWeight) * 100;
      if (pct < 1.5 || pct > 98.5 || pct - lastPercent < 2.2) continue;
      ticks.push({ percent: Math.round(pct * 10) / 10, pageIndex });
      lastPercent = pct;
    }
    return ticks;
  }
  const max = maxIndex.value;
  if (max <= 0 || pages.length < 3 || reader.currentBook?.type === 'manga') return [];
  const ticks: ReaderChapterTick[] = [];
  let prevChapter = pages[0]?.chapterIndex;
  let lastPercent = -10;
  for (let i = 1; i < pages.length; i++) {
    const chapter = pages[i]?.chapterIndex;
    if (chapter === undefined || chapter === prevChapter) continue;
    prevChapter = chapter;
    const pct = (i / max) * 100;
    if (pct < 1.5 || pct > 98.5 || pct - lastPercent < 2.2) continue;
    ticks.push({ percent: Math.round(pct * 10) / 10, pageIndex: i });
    lastPercent = pct;
  }
  return ticks;
});

const previewPage = computed(() => reader.activePages[previewIndex.value]);
const previewPageNumber = computed(() => pageNumberFor(previewPage.value, previewIndex.value));
const previewChapterTitle = computed(() => chapterTitleFor(previewPage.value));
const previewNovelProgress = computed(() => estimateNovelProgress(previewIndex.value));
const rangeValueText = computed(() => previewNovelProgress.value === null
  ? t('{0}，第 {1} 页', { 0: previewChapterTitle.value, 1: previewPageNumber.value })
  : `${previewChapterTitle.value} · ${Math.round(previewNovelProgress.value)}%`);
const bubblePageLabel = computed(() => {
  if (previewNovelProgress.value !== null) {
    return `${Math.round(previewNovelProgress.value)}%`;
  }
  if (total.value > 0) {
    return `${t('第 {0} / {1} 页', { 0: previewPageNumber.value, 1: total.value })} · ${Math.round(progress.value)}%`;
  }
  return t('第 {0} 页', { 0: previewPageNumber.value });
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
  pageCountVisible.value = true;
  if (pageCountTimer) clearTimeout(pageCountTimer);
  pageCountTimer = setTimeout(() => {
    pageCountVisible.value = false;
    pageCountTimer = null;
  }, 1200);
});

watch(() => ui.readerChromeVisible, visible => {
  if (visible) trackVisible.value = true;
  else if (!pointerActive.value && !keyboardFocus.value && !trackHovered.value) trackVisible.value = false;
});

watch(maxIndex, value => {
  if (!scrubbing.value && sliderValue.value > value) sliderValue.value = Math.max(0, value);
});

watch(() => reader.currentBook?.id, () => {
  abortPointer();
  scrubbing.value = false;
  dragging.value = false;
  trackVisible.value = true;
  trackHovered.value = false;
  pageCountVisible.value = false;
  if (pageCountTimer) {
    clearTimeout(pageCountTimer);
    pageCountTimer = null;
  }
  hoveredTickIndex.value = null;
  sliderValue.value = Math.min(reader.currentIndex, maxIndex.value);
});

function pageNumberFor(page: ReaderPage | undefined, index: number) {
  const pageNumber = Number(page?.pageNumber);
  if (Number.isFinite(pageNumber) && pageNumber > 0) return pageNumber;
  return index + 1;
}

function chapterTitleFor(page: ReaderPage | undefined) {
  const explicit = String(page?.chapterTitle || '').trim();
  if (explicit) return explicit;
  const chapters = reader.currentBook?.chapters;
  const chapterIndex = page?.chapterIndex;
  if (chapters && Number.isInteger(chapterIndex)) {
    const title = String(chapters[chapterIndex as number]?.title || '').trim();
    if (title) return title;
  }
  return reader.currentBook?.title || '';
}

function clampSliderValue(value: number) {
  return Math.max(0, Math.min(maxIndex.value, Number.isFinite(value) ? value : 0));
}

function onInput(event: Event) {
  if (touchPointerActive) return;
  if (ignoreRevealChange) {
    sliderValue.value = reader.currentIndex;
    return;
  }
  if (mouseSnapTarget !== null && !dragging.value) {
    sliderValue.value = mouseSnapTarget;
    return;
  }
  sliderValue.value = clampSliderValue(Number((event.target as HTMLInputElement).value));
  triggerPageHaptic();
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
  if (target !== reader.currentIndex) reader.jumpToPage(target);
  sliderValue.value = reader.currentIndex;
}

function findChapterTickAtClientX(clientX: number) {
  const bounds = rangeEl.value?.getBoundingClientRect();
  if (!bounds || !bounds.width) return null;
  return findChapterTickAtX(chapterTicks.value, clientX, bounds.left, bounds.width);
}

function updateHoveredTick(clientX: number) {
  hoveredTickIndex.value = findChapterTickAtClientX(clientX)?.pageIndex ?? null;
}

function onPointerDown(event: PointerEvent) {
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  if (event.pointerType !== 'mouse' && event.isPrimary === false) return;
  if (pointerActive.value && activePointerId !== null && event.pointerId !== activePointerId) return;
  if (event.pointerType !== 'mouse' && !trackVisible.value) {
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
  if (event.pointerType !== 'mouse') {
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
      applyTouchSliderAt(pointerStartX, true);
    }, 350);
    return;
  }
  // 先用当前显示的刻度做命中判定，避免开启 scrubbing 后增量分页切换刻度坐标系。
  const snappedTick = findChapterTickAtClientX(event.clientX);
  mouseSnapTarget = snappedTick ? snappedTick.pageIndex : null;
  hoveredTickIndex.value = mouseSnapTarget;
  if (mouseSnapTarget !== null) {
    sliderValue.value = mouseSnapTarget;
  }
  scrubbing.value = true;
  dragging.value = false;
  ui.pinChrome();
  // 这里不能对 input 调 setPointerCapture：WebKit 给 range 捕获指针后原生拖动会完全失效
  // （webkit.org/b/219636），macOS 桌面端按下鼠标就拖不动滑条。改为在 window 上收尾。
}

function onTrackPointerEnter(event: PointerEvent) {
  if (event.pointerType === 'mouse' && canHoverTrack()) {
    trackHovered.value = true;
    trackVisible.value = true;
    if (!pointerActive.value) updateHoveredTick(event.clientX);
  }
}

function onTrackPointerMove(event: PointerEvent) {
  if (event.pointerType !== 'mouse' || !canHoverTrack()) return;
  if (pointerActive.value) {
    if (dragging.value) hoveredTickIndex.value = null;
    return;
  }
  updateHoveredTick(event.clientX);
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
      if (!dragging.value && Math.abs(event.clientX - pointerStartX) >= 3) {
        dragging.value = true;
      }
      applyTouchSliderAt(event.clientX);
    }
    return;
  }
  if (!pointerActive.value || event.pointerId !== activePointerId || dragging.value) return;
  if (Math.hypot(event.clientX - pointerStartX, event.clientY - pointerStartY) >= 3) {
    dragging.value = true;
    hoveredTickIndex.value = null;
    if (mouseSnapTarget !== null) {
      mouseSnapTarget = null;
      setSliderFromPointer(event.clientX);
    }
  }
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

function applyTouchSliderAt(clientX: number, isActivation = false) {
  const bounds = rangeEl.value?.getBoundingClientRect();
  if (!bounds || !bounds.width) return;
  const snap = resolveTouchChapterSnap(chapterTicks.value, clientX, bounds.left, bounds.width, touchSnapTickIndex.value);
  if (snap.snappedTick) {
    touchSnapTickIndex.value = snap.snappedTick.pageIndex;
    sliderValue.value = clampSliderValue(snap.snappedTick.pageIndex);
    if (touchWeightedProgress.value !== null) touchWeightedProgress.value = snap.snappedTick.percent;
    if (snap.newlySnapped) triggerChapterSnapHaptic();
    return;
  }
  touchSnapTickIndex.value = null;
  const ratio = Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width));
  if (touchWeightedProgress.value !== null) {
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

function setSliderFromPointer(clientX: number) {
  const bounds = rangeEl.value?.getBoundingClientRect();
  if (!bounds || !bounds.width) return;
  sliderValue.value = clampSliderValue(((clientX - bounds.left) / bounds.width) * maxIndex.value);
  triggerPageHaptic();
}

function endPointer(commitValue: boolean) {
  if (!pointerActive.value) return;
  const shouldCommit = commitValue && (!touchPointerActive || touchScrubActive);
  const wasScrubbing = scrubbing.value;
  const pid = activePointerId;
  const wasTouch = touchPointerActive;
  if (touchHoldTimer) clearTimeout(touchHoldTimer);
  touchHoldTimer = null;
  pointerActive.value = false;
  activePointerId = null;
  mouseSnapTarget = null;
  touchSnapTickIndex.value = null;
  touchWeightedProgress.value = null;
  touchPointerActive = false;
  touchHoldPending = false;
  touchScrubActive = false;
  if (wasTouch) releaseTouchPointerCapture(pid);
  scrubbing.value = false;
  dragging.value = false;
  if (shouldCommit) commit();
  else sliderValue.value = reader.currentIndex;
  if (rangeEl.value) rangeEl.value.value = String(sliderValue.value);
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

  let target: number | null = null;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') target = previewIndex.value - 1;
  else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') target = previewIndex.value + 1;
  else if (event.key === 'Home') target = 0;
  else if (event.key === 'End') target = maxIndex.value;
  else if (event.key === 'PageUp') target = previewIndex.value - Math.max(1, Math.round(maxIndex.value / 10));
  else if (event.key === 'PageDown') target = previewIndex.value + Math.max(1, Math.round(maxIndex.value / 10));
  else return;

  // 不让原生 range 再按 step 改一次值；键盘整页步进由这里统一处理。
  event.preventDefault();
  sliderValue.value = clampSliderValue(target);
  commit();
}

// 系统级打断（切后台 / 窗口失焦）时兜底复位，避免 chromePinned 被永久钉住
function abortPointer() {
  if (pointerActive.value) endPointer(false);
}
onMounted(() => {
  window.addEventListener('blur', abortPointer);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('pointercancel', onWindowPointerCancel);
});
onBeforeUnmount(() => {
  abortPointer();
  if (pageCountTimer) clearTimeout(pageCountTimer);
  if (touchHoldTimer) clearTimeout(touchHoldTimer);
  if (revealChangeTimer) clearTimeout(revealChangeTimer);
  window.removeEventListener('blur', abortPointer);
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onWindowPointerUp);
  window.removeEventListener('pointercancel', onWindowPointerCancel);
});
</script>
