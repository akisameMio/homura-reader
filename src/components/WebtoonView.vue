<template>
  <div class="relative w-full h-full">
    <!-- Manga: 纵向条漫瀑布流，图片懒加载 -->
    <div
      v-if="isManga"
      ref="scrollRoot"
      data-reader-scroll
      :data-webtoon-fit="reader.layoutConfig.webtoonFit"
      class="no-scrollbar w-full h-full overscroll-contain touch-pan-y flex flex-col items-center py-2 gap-2"
      style="overflow-y: auto; scroll-padding-top: calc(3.5rem + env(safe-area-inset-top)); scroll-padding-bottom: calc(4.5rem + env(safe-area-inset-bottom));"
    >
      <div
        v-for="(p, idx) in reader.activePages"
        :key="idx"
        :id="'webtoon-page-' + idx"
        :data-page-label="t('第 {0} 页', { 0: p.pageNumber })"
        class="webtoon-page w-full flex flex-col items-center justify-center shrink-0"
        :style="webtoonPageStyle(p)"
      >
        <img
          :data-lazy-index="idx"
          :width="p.imageWidth || undefined"
          :height="p.imageHeight || undefined"
          class="manga-page-img bg-[var(--bg-card)] shadow-[0_1px_3px_color-mix(in_oklab,var(--md-shadow-color-soft)_24%,transparent)] rounded-sm select-none"
          :class="webtoonImageClass(p)"
          :alt="t('第 {0} 页', { 0: p.pageNumber })"
          crossorigin="anonymous"
          decoding="async"
          draggable="false"
        />
      </div>
      <div class="shrink-0" style="height: calc(4.5rem + env(safe-area-inset-bottom));" aria-hidden="true"></div>
    </div>

    <!-- Novel: 长卷连续滚动 -->
    <div
      v-else
      ref="scrollRoot"
      data-reader-scroll
      class="no-scrollbar w-full h-full overscroll-contain touch-pan-y py-4 px-3 sm:px-2"
      style="overflow-y: auto; scroll-padding-top: calc(3.5rem + env(safe-area-inset-top)); scroll-padding-bottom: calc(4.5rem + env(safe-area-inset-bottom));"
    >
      <div ref="novelContent" :style="novelContentStyle" class="mx-auto bg-[var(--md-reader-paper)] border-[0.5px] border-[var(--md-reader-rule)] rounded-[16px] p-5 sm:p-12 space-y-8">
        <section
          v-for="p in reader.activePages"
          :key="p.pageNumber"
          :id="'webtoon-page-' + ((p.pageNumber ?? 0) - 1)"
          data-novel-section
          class="webtoon-chapter border-b-[0.5px] border-[var(--md-reader-rule)] pb-6 last:border-none"
        >
          <div v-if="!isShadowChapter(p)" class="text-xs font-bold text-[var(--md-reader-ink-soft)] mb-4 flex items-center gap-2">
            <span class="truncate">{{ p.title }}</span>
            <i class="block w-[0.5px] h-3 shrink-0 bg-current opacity-30"></i>
            <span class="shrink-0">{{ t('第 {0} 章', { 0: p.pageNumber }) }}</span>
          </div>
          <EpubScrollChapter
            v-if="isShadowChapter(p) && reader.currentBook"
            :book="reader.currentBook"
            :chapter-index="Number(p.chapterIndex ?? 0)"
            :user-options="epubUserOptions"
            @click="onContentLink"
            @content-load="onContentLoad"
          />
          <div v-else class="epub-content md-reader-prose select-text" :data-chapter-index="p.chapterIndex" @click="onContentLink" v-html="p.html"></div>
        </section>
      </div>
      <div class="shrink-0" style="height: calc(4.5rem + env(safe-area-inset-bottom));" aria-hidden="true"></div>
    </div>

    <ReaderFooter />
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 纵向条漫 / 长卷滚动视图
   ----------------------------------------------------------------------------
   漫画由滚动位置驱动 prioritised 解码队列，IntersectionObserver 只负责
   进出视口通知；小说整卷直出。滚动位置实时回写 currentIndex 并防抖存进度。
   ========================================================================== */

import { shallowRef, computed, nextTick, onMounted, onBeforeUnmount, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useThemeStore } from '../stores/theme.ts';
import { decodePageImage, releaseDistantPageUrls, type MangaPageItem } from '../services/pagination.ts';
import { shouldUseEpubShadow, resolveEpubUserOptions } from '../services/epubColumns.ts';
import type { EpubUserOverrideOptions } from '../services/epubCss.ts';
import { resolveProseStyle } from '../services/readerLayout.ts';
import { logRuntimeOperation } from '../services/runtimeLogs.ts';
import { decodeVisibleReaderImages, standaloneCover } from '../services/readerTransition.ts';
import { clearOriginalImageSource, enhanceImageElement, getOriginalImageSource, IMAGE_ENHANCE_ENABLED, restoreOriginalImageElement } from '../services/imageUpscaler.ts';
import type { TaskPriority } from '../services/priorityQueue.ts';
import type { Book, ReaderPage } from '../types.ts';
import EpubScrollChapter from './EpubScrollChapter.vue';
import ReaderFooter from './ReaderFooter.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const MANGA_DECODE_CONCURRENCY = 2;
const MANGA_VISIBLE_MARGIN = 2;
const MANGA_QUEUE_WINDOW = 18;
// 窄屏也保留档位差异，避免三个宽度都被视口截成同一值。
const NOVEL_SCROLL_WIDTHS: Record<string, string> = {
  screen: 'min(90%, 660px)',
  medium: 'min(95%, 720px)',
  wide: 'min(100%, 1024px)'
};

const props = defineProps({ opening: Boolean });
const emit = defineEmits<{ 'first-frame': [book: Book, ready: boolean, cover?: HTMLImageElement | null] }>();
const reader = useReaderStore();
const theme = useThemeStore();

function findAnchorFromEvent(event: MouseEvent): HTMLAnchorElement | null {
  if (typeof event.composedPath === 'function') {
    for (const node of event.composedPath()) {
      const el = node as Element | null;
      if (el && typeof el.matches === 'function' && el.matches('a[href]')) {
        return el as HTMLAnchorElement;
      }
    }
  }
  return (event.target as Element | null)?.closest<HTMLAnchorElement>('a[href]') ?? null;
}

function onContentLink(event: MouseEvent) {
  const link = findAnchorFromEvent(event);
  if (!link) return;
  event.preventDefault();
  event.stopPropagation();
  if (reader.currentBook?.format !== 'epub' && reader.currentBook?.format !== 'chm') return;
  const rawChapterIndex = link.closest('[data-chapter-index]')?.getAttribute('data-chapter-index')
    ?? (event.currentTarget as HTMLElement | null)?.getAttribute('data-chapter-index');
  const chapterIndex = Number(rawChapterIndex);
  reader.followEpubLink(link.getAttribute('href') || '', chapterIndex);
}

const scrollRoot = shallowRef<HTMLElement | null>(null);
const novelContent = shallowRef<HTMLElement | null>(null);
let scrollFrame = 0;
let novelOffsetFrame = 0;
let mangaOffsetFrame = 0;
let novelOffsets: number[] = [];
let mangaPageOffsets: number[] = [];
let mangaImages: HTMLImageElement[] = [];
const mangaDecodeQueue = new Map<number, { index: number; imgEl: HTMLImageElement; pageData: ReaderPage; seq: number; force?: boolean }>();
const mangaDecoding = new Map<number, number>();
const mangaLoadedIndexes = new Set<number>();
let mangaDecodeActive = 0;
let mangaDecodeSeq = 0;
let mangaDecodeToken = 0;
let lastMangaDirection = 1;
let lastScrollTop = 0;
let lastScrollAt = 0;
let mangaScrollVelocity = 0;
let webtoonScrollTimer = 0;
let webtoonScrollSettleTimer = 0;
let webtoonScrollTarget: number | null = null;
let webtoonScrollLastAt = 0;
let readingOperationTimer = 0;
let readingOperationStartIndex: number | null = null;
const WEBTOON_SCROLL_INTERVAL = 90;
const WEBTOON_SCROLL_SETTLE = 400;
const mountedBookId = reader.currentBook?.id;
const mountedBook = reader.currentBook;
const initialMangaIndex = reader.currentBook?.type === 'manga' ? reader.currentIndex : 0;
let restoringMangaProgress = initialMangaIndex > 0;
let disposed = false;
let boundsObserver: ResizeObserver | null = null;
let novelContentObserver: ResizeObserver | null = null;
let lastMangaImage: HTMLImageElement | null = null;
let enhanceGeneration = 0;
const mangaHasStableLayout = Boolean(mountedBook?.pageItems?.length && mountedBook.pageItems.every(hasPageSize));

const novelContentStyle = computed(() => ({
  ...resolveProseStyle(reader.layoutConfig),
  maxWidth: NOVEL_SCROLL_WIDTHS[reader.layoutConfig.webtoonFit] ?? NOVEL_SCROLL_WIDTHS.screen
}));
const isManga = computed(() => reader.currentBook && reader.currentBook.type === 'manga');
const useEpubShadow = computed(() => shouldUseEpubShadow(reader.currentBook, reader.layoutConfig));

function isShadowChapter(page: ReaderPage): boolean {
  if (!useEpubShadow.value || !reader.currentBook) return false;
  const idx = Number(page.chapterIndex);
  return Number.isInteger(idx) && typeof reader.currentBook.chapters?.[idx]?.shadowHtml === 'string';
}

function buildCurrentEpubUserOptions(): EpubUserOverrideOptions {
  const styleSource = novelContent.value || document.documentElement;
  const computedStyle = getComputedStyle(styleSource);
  const inkColor = computedStyle.getPropertyValue('--md-reader-ink').trim() || computedStyle.color?.trim() || undefined;
  const linkColor = computedStyle.getPropertyValue('--md-primary').trim() || undefined;
  const darkSurface = theme.readerSurfaceMode === 'settings' && theme.effectiveSurfaceMode === 'dark';
  return resolveEpubUserOptions(reader.layoutConfig, {
    inkColor,
    linkColor,
    darkSurface,
    writingMode: 'horizontal-tb'
  });
}

const epubUserOptions = shallowRef<EpubUserOverrideOptions>(
  resolveEpubUserOptions(reader.layoutConfig, { writingMode: 'horizontal-tb' })
);

function sameEpubUserOptions(a: EpubUserOverrideOptions, b: EpubUserOverrideOptions) {
  return a.fontSize === b.fontSize
    && a.fontFamily === b.fontFamily
    && a.lineHeight === b.lineHeight
    && a.inkColor === b.inkColor
    && a.linkColor === b.linkColor
    && a.darkSurface === b.darkSurface
    && a.writingMode === b.writingMode
    && a.forceFontFamily === b.forceFontFamily
    && a.forceLineHeight === b.forceLineHeight;
}

function syncEpubUserOptions() {
  if (!useEpubShadow.value) return;
  const next = buildCurrentEpubUserOptions();
  if (!sameEpubUserOptions(epubUserOptions.value, next)) {
    epubUserOptions.value = next;
  }
}

function hasPageSize(page: ReaderPage | null | undefined) {
  return Number(page?.imageWidth) > 0 && Number(page?.imageHeight) > 0;
}

function webtoonPageStyle(page: ReaderPage) {
  if (!hasPageSize(page)) return undefined;
  const width = Number(page?.imageWidth) || 0;
  const height = Number(page?.imageHeight) || 0;
  const ratio = width / height;
  const aspectRatio = `${width} / ${height}`;

  const fit = reader.layoutConfig.webtoonFit;
  if (fit === 'screen') {
    // 对应旧的 max-height + w-auto：宽度受容器、原图宽度和屏幕高度三重限制。
    const naturalWidth = width > 0 ? `${width}px` : '100%';
    return {
      width: `min(100%, min(${naturalWidth}, calc((100dvh - 6rem) * ${ratio})))`,
      aspectRatio
    };
  }
  return {
    width: fit === 'medium' ? 'min(100%, 720px)' : 'min(100%, 1024px)',
    aspectRatio
  };
}

function webtoonImageClass(page: ReaderPage) {
  if (hasPageSize(page)) return 'block w-full h-full object-contain';
  const fit = reader.layoutConfig.webtoonFit;
  if (fit === 'screen') return 'max-h-[calc(100dvh-6rem)] w-auto max-w-full object-contain mx-auto';
  if (fit === 'medium') return 'w-full max-w-[720px] h-auto object-contain mx-auto';
  return 'w-full max-w-[1024px] h-auto object-contain mx-auto';
}

// 条漫滚出预载窗口后释放原图 URL 与 DOM 位图，避免整本图的编码字节都留在内存里。
function releaseFarWebtoonPages(currentIdx: number) {
  if (mountedBook) releaseDistantPageUrls(mountedBook, currentIdx, 6);
}

function cancelMangaDecode(index: number) {
  mangaImages[index]?.parentElement?.classList.remove('is-page-loading', 'is-page-revealing');
  mangaDecodeQueue.delete(index);
  // 原生解压无法真正中止；删掉 token 让迟到结果不再写回 img。
  mangaDecoding.delete(index);
}

// 清掉 src 会同步丢掉图片的固有高度，整卷高度瞬间缩短会把滚动位置带跑。
// 释放前把当前渲染高度钉在页面容器上，重新解码后再恢复自然布局。
function releaseImageElement(imgEl: HTMLImageElement) {
  // 还在加载的页不要急着放掉：此时量到的是 alt 行高，会把整卷高度记小。
  if (!imgEl?.getAttribute('src') || !imgEl.complete || !imgEl.naturalHeight) return;
  const wrapper = imgEl.parentElement;
  const height = imgEl.getBoundingClientRect().height;
  if (wrapper && height > 0) {
    wrapper.style.height = `${height}px`;
    wrapper.dataset.placeholderHeight = '1';
  }
  imgEl.style.visibility = 'hidden';
  imgEl.removeAttribute('src');
  // 下次滚回来必须重新走 decode；只删 src 会命中 data-current-src 的旧判断。
  imgEl.removeAttribute('data-current-src');
  imgEl.removeAttribute('data-enhanced-key');
  clearOriginalImageSource(imgEl);
  const index = Number(imgEl.getAttribute('data-lazy-index'));
  if (Number.isInteger(index)) {
    mangaLoadedIndexes.delete(index);
    cancelMangaDecode(index);
  }
}

let firstFrameReported = false;
const failedOpeningImages = new Set<number>();
// 开屏首帧只能等解码 Promise，而 img.decode() 在 WKWebView 上偶发不结算：
// 只等 Promise 会让整本书卡到 App 的 15 秒兜底，所以开屏期间按 DOM 的实际
// 可显示状态周期性复查一次，Promise 悬挂但图已经能用时也能开屏。
const OPENING_FRAME_RECHECK_MS = 200;
let openingRecheckTimer = 0;

function stopOpeningRecheck() {
  if (!openingRecheckTimer) return;
  window.clearTimeout(openingRecheckTimer);
  openingRecheckTimer = 0;
}

function scheduleOpeningRecheck() {
  if (openingRecheckTimer || disposed || firstFrameReported) return;
  openingRecheckTimer = window.setTimeout(() => {
    openingRecheckTimer = 0;
    if (disposed || firstFrameReported || !props.opening || !isManga.value) return;
    pollOpeningMangaFrame();
    scheduleOpeningRecheck();
  }, OPENING_FRAME_RECHECK_MS);
}

function reportFirstFrame(ready: boolean, cover?: HTMLImageElement | null) {
  if (firstFrameReported || !mountedBook || disposed || reader.currentBook !== mountedBook) return;
  firstFrameReported = true;
  stopOpeningRecheck();
  emit('first-frame', mountedBook, ready, cover);
}

// 条漫页“像素已经能用”的唯一判定：src 已就位、浏览器加载完成且有高度
function hasUsablePixels(imgEl: HTMLImageElement | null | undefined) {
  return !!imgEl && !!imgEl.getAttribute('src') && imgEl.complete && imgEl.naturalHeight > 0;
}

function syncWebtoonImageEnhancement(
  index: number,
  imgEl: HTMLImageElement | null | undefined,
  priority: TaskPriority = 'high'
) {
  if (!IMAGE_ENHANCE_ENABLED || disposed || !isManga.value || !imgEl) return;
  const mode = reader.layoutConfig.imageEnhance;
  const pageItem = reader.activePages[index]?.itemRef as MangaPageItem | undefined;
  if (mode === 'off') {
    restoreOriginalImageElement(imgEl, pageItem?.url);
    return;
  }
  const sourceUrl = getOriginalImageSource(imgEl) || pageItem?.url || '';
  if (!sourceUrl || !hasUsablePixels(imgEl)) return;
  const generation = enhanceGeneration;
  void enhanceImageElement(imgEl, sourceUrl, mode, {
    priority,
    page: pageItem,
    isStale: () => disposed
      || generation !== enhanceGeneration
      || reader.layoutConfig.imageEnhance !== mode
      || !mangaLoadedIndexes.has(index)
  });
}

function markMangaImageLoaded(index: number, imgEl: HTMLImageElement) {
  mangaLoadedIndexes.add(index);
  const page = reader.activePages[index];
  const item = page?.itemRef as { imageWidth?: number; imageHeight?: number } | undefined;
  if (item && !item.imageWidth && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
    item.imageWidth = imgEl.naturalWidth;
    item.imageHeight = imgEl.naturalHeight;
    page.imageWidth = imgEl.naturalWidth;
    page.imageHeight = imgEl.naturalHeight;
  }
  restoreImageElement(imgEl);
  if (IMAGE_ENHANCE_ENABLED && reader.layoutConfig.imageEnhance !== 'off') {
    syncWebtoonImageEnhancement(index, imgEl, props.opening ? 'low' : 'high');
  }
}

function checkOpeningMangaFrame(index: number, ready: boolean) {
  if (firstFrameReported) return;
  if (!props.opening) {
    if (index === initialMangaIndex) reportFirstFrame(ready);
    return;
  }
  if (!ready) failedOpeningImages.add(index);
  pollOpeningMangaFrame();
}

// 开屏首帧判定：只看当前 DOM 的可显示状态，任何一条异步链悬挂都不该把开屏卡死。
function pollOpeningMangaFrame() {
  if (firstFrameReported || !props.opening) return;
  if (failedOpeningImages.has(initialMangaIndex)) {
    reportFirstFrame(false);
    return;
  }
  // 首帧页的 img 可能已经能用（像素已就绪）但解码 Promise 还没结算，
  // 以 DOM 状态为准先记成已加载，别让一条悬挂的 Promise 挡住开屏。
  const openingImage = mangaImages[initialMangaIndex];
  if (!mangaLoadedIndexes.has(initialMangaIndex) && hasUsablePixels(openingImage)) {
    markMangaImageLoaded(initialMangaIndex, openingImage);
  }
  if (!mangaLoadedIndexes.has(initialMangaIndex)) {
    if (!mangaDecoding.has(initialMangaIndex) && !mangaDecodeQueue.has(initialMangaIndex)) {
      enqueueMangaDecode(initialMangaIndex, { force: true });
    }
    return;
  }
  if (!scrollRoot.value || scrollRoot.value.clientHeight <= 0) return;
  for (let pass = 0; pass < 4; pass++) {
    if (!mangaHasStableLayout || !hasValidMangaOffsets()) {
      measureMangaOffsets();
      if (!mangaHasStableLayout && initialMangaIndex > 0 && hasValidMangaOffsets()) {
        scrollToSection(initialMangaIndex, 'auto');
        measureMangaOffsets();
      }
    }
    const { start, end } = getMangaVisibleRange();
    const pending: number[] = [];
    let progressed = false;
    for (let page = start; page <= end; page++) {
      if (failedOpeningImages.has(page)) {
        reportFirstFrame(false);
        return;
      }
      if (mangaLoadedIndexes.has(page)) continue;
      const imgEl = mangaImages[page];
      if (hasUsablePixels(imgEl)) {
        markMangaImageLoaded(page, imgEl);
        progressed = true;
        continue;
      }
      pending.push(page);
    }
    if (pending.length === 0) {
      if (!progressed) {
        reportFirstFrame(true, initialMangaIndex === 0 ? mangaImages[0] : null);
        return;
      }
      continue;
    }
    pending.sort((left, right) => {
      const diff = Math.abs(left - initialMangaIndex) - Math.abs(right - initialMangaIndex);
      return diff || (left - right);
    });
    const targets = mangaHasStableLayout ? pending : pending.slice(0, MANGA_DECODE_CONCURRENCY);
    for (const page of targets) {
      enqueueMangaDecode(page, { force: true });
    }
    if (targets.some(page => mangaDecoding.has(page) || mangaDecodeQueue.has(page))) return;
    if (!progressed) {
      reportFirstFrame(false);
      return;
    }
  }
  reportFirstFrame(true, initialMangaIndex === 0 ? mangaImages[0] : null);
}

function restoreImageElement(imgEl: HTMLImageElement) {
  const wrapper = imgEl?.parentElement;
  if (wrapper?.dataset.placeholderHeight) {
    wrapper.style.height = '';
    delete wrapper.dataset.placeholderHeight;
  }
  if (imgEl) imgEl.style.visibility = '';
}

function enqueueMangaDecode(index: number, options: { force?: boolean } = {}) {
  if (disposed || !isManga.value) return;
  const imgEl = mangaImages[index];
  const pageData = reader.activePages[index];
  if (!imgEl || !pageData) return;
  if (hasUsablePixels(imgEl)) {
    imgEl.parentElement?.classList.remove('is-page-loading');
    markMangaImageLoaded(index, imgEl);
    return;
  }
  if (mountedBook?.remote) {
    imgEl.parentElement?.classList.add('is-page-loading');
  }
  if (mangaDecoding.has(index)) return;
  const pending = mangaDecodeQueue.get(index);
  if (pending) {
    if (options.force) pending.force = true;
    return;
  }
  mangaDecodeQueue.set(index, {
    index,
    imgEl,
    pageData,
    seq: mangaDecodeSeq++,
    ...(options.force ? { force: true } : {})
  });
  pumpMangaDecodeQueue();
}

function mangaDecodeScore(index: number, visible: { start: number; end: number }, current: number) {
  if (index >= visible.start && index <= visible.end) {
    return Math.abs(index - current);
  }
  const signedOffset = (index - current) * lastMangaDirection;
  // 预取方向比回滚方向更值得先解；旧任务的距离必须按最新阅读线实时计算。
  return signedOffset >= 0 ? 100 + signedOffset : 500 - signedOffset;
}

// 高速滑动时只保留少量在途任务，新视口可以插队到旧预取前面；
// 否则几十页同时调原生解压，会把当前可见页堵在 IPC 队列末尾。
function pumpMangaDecodeQueue() {
  if (disposed || !isManga.value) return;
  const visible = getMangaVisibleRange();
  const current = reader.currentIndex;
  for (const [index, task] of mangaDecodeQueue) {
    if (!props.opening && !task.force && Math.abs(index - current) > MANGA_QUEUE_WINDOW) {
      task.imgEl.parentElement?.classList.remove('is-page-loading');
      mangaDecodeQueue.delete(index);
    }
  }
  while (mangaDecodeActive < MANGA_DECODE_CONCURRENCY && mangaDecodeQueue.size > 0) {
    let best: { index: number; imgEl: HTMLImageElement; pageData: ReaderPage; seq: number; force?: boolean } | null = null;
    let bestScore = Infinity;
    for (const task of mangaDecodeQueue.values()) {
      const score = mangaDecodeScore(task.index, visible, current);
      if (!best || score < bestScore || (score === bestScore && task.seq < best.seq)) {
        best = task;
        bestScore = score;
      }
    }
    if (!best) break;
    mangaDecodeQueue.delete(best.index);
    const token = ++mangaDecodeToken;
    mangaDecoding.set(best.index, token);
    mangaDecodeActive++;
    const pageWrapper = mountedBook?.remote ? best.imgEl.parentElement : null;
    if (pageWrapper && !hasUsablePixels(best.imgEl)) {
      pageWrapper.classList.add('is-page-loading');
    }
    decodePageImage(best.imgEl, best.pageData.itemRef as MangaPageItem, {
      preserveSrcOnEmpty: true,
      requireDecode: props.opening
    })
      .then(ok => {
        if (disposed || reader.currentBook?.id !== mountedBookId) return;
        if (mangaDecoding.get(best.index) !== token) return;
        const ready = ok && best.imgEl.naturalWidth > 0;
        if (ready) markMangaImageLoaded(best.index, best.imgEl);
        checkOpeningMangaFrame(best.index, ready);
      })
      .catch(err => {
        if (!disposed) console.warn('[HOMURA] 条漫页面解码失败', best.index, err);
        if (mangaDecoding.get(best.index) === token) checkOpeningMangaFrame(best.index, false);
      })
      .finally(() => {
        if (disposed) return;
        if (mangaDecoding.get(best.index) === token) {
          mangaDecoding.delete(best.index);
          if (pageWrapper?.classList.contains('is-page-loading')) {
            pageWrapper.classList.remove('is-page-loading');
            if (hasUsablePixels(best.imgEl)) {
              pageWrapper.classList.add('is-page-revealing');
              window.setTimeout(() => pageWrapper.classList.remove('is-page-revealing'), 230);
            }
          }
        }
        mangaDecodeActive--;
        if (!props.opening) releaseFarMangaImages();
        pumpMangaDecodeQueue();
      });
  }
}

function getMangaVisibleRange() {
  const root = scrollRoot.value;
  const lastIndex = reader.activePages.length - 1;
  if (!root || lastIndex < 0) return { start: 0, end: 0 };
  ensureMangaOffsets();
  if (!hasValidMangaOffsets()) {
    const fallback = Math.min(lastIndex, Math.max(0, props.opening ? initialMangaIndex : reader.currentIndex));
    return { start: fallback, end: fallback };
  }
  const start = findMangaPageIndex(root.scrollTop);
  const end = Math.max(start, findMangaPageIndex(root.scrollTop + root.clientHeight));
  return {
    start: Math.min(start, lastIndex),
    end: Math.min(end, lastIndex)
  };
}

function getMangaRetentionRange() {
  const lastIndex = reader.activePages.length - 1;
  const visible = getMangaVisibleRange();
  const ahead = mangaPrefetchAhead();
  if (lastMangaDirection < 0) {
    return {
      start: Math.max(0, visible.start - ahead),
      end: Math.min(lastIndex, visible.end + MANGA_VISIBLE_MARGIN)
    };
  }
  return {
    start: Math.max(0, visible.start - MANGA_VISIBLE_MARGIN),
    end: Math.min(lastIndex, visible.end + ahead)
  };
}

function releaseFarMangaImages() {
  if (props.opening) return;
  const root = scrollRoot.value;
  if (!root) return;
  const range = getMangaRetentionRange();
  if (mangaLoadedIndexes.size === 0) return;
  const rootRect = root.getBoundingClientRect();
  // 只检查已解码的页，避免每帧遍历整本书的几千张图。
  for (const index of mangaLoadedIndexes) {
    if (index >= range.start && index <= range.end) continue;
    const imgEl = mangaImages[index];
    if (!imgEl) continue;
    // 页偏移可能因图片尚未加载而短暂滞后；真实矩形仍与视口相交时绝不释放。
    const pageRect = (imgEl.parentElement || imgEl).getBoundingClientRect();
    if (pageRect.bottom > rootRect.top && pageRect.top < rootRect.bottom) continue;
    releaseImageElement(imgEl);
  }
}

function hasValidMangaOffsets() {
  const count = reader.activePages.length;
  if (!count || mangaPageOffsets.length !== count) return false;
  return count === 1 || mangaPageOffsets[count - 1] > mangaPageOffsets[0];
}

function measureMangaOffsets() {
  const root = scrollRoot.value;
  if (!root || disposed || !isManga.value || root.clientHeight <= 0) {
    mangaPageOffsets = [];
    return;
  }
  const pages = root.querySelectorAll('.webtoon-page');
  const rootOffsetParent = root.offsetParent;
  const offsets = Array.from(pages as unknown as HTMLElement[], (page: HTMLElement) => {
    if (page.offsetParent === root) return page.offsetTop;
    if (rootOffsetParent && page.offsetParent === rootOffsetParent) {
      return page.offsetTop - root.offsetTop;
    }
    // 极端布局下 offsetParent 不一致时才退回可视坐标；入场缩放期间不会走这里。
    return page.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
  });
  if (offsets.length > 1 && offsets[offsets.length - 1] <= offsets[0]) {
    mangaPageOffsets = [];
    return;
  }
  mangaPageOffsets = offsets;
}

function scheduleMangaOffsetMeasure() {
  if (disposed || !isManga.value || mangaOffsetFrame) return;
  mangaOffsetFrame = requestAnimationFrame(() => {
    mangaOffsetFrame = 0;
    measureMangaOffsets();
    if (props.opening && !firstFrameReported) {
      if (initialMangaIndex > 0 && hasValidMangaOffsets()) {
        scrollToSection(initialMangaIndex, 'auto');
        measureMangaOffsets();
      }
      if (mangaLoadedIndexes.has(initialMangaIndex)) {
        checkOpeningMangaFrame(initialMangaIndex, true);
      }
    }
    syncMangaScrollPosition();
  });
}

function ensureMangaOffsets() {
  if (!hasValidMangaOffsets()) measureMangaOffsets();
}

function scheduleReadingOperationLog(previousIndex: number) {
  if (readingOperationStartIndex === null) readingOperationStartIndex = previousIndex;
  if (readingOperationTimer) window.clearTimeout(readingOperationTimer);
  readingOperationTimer = window.setTimeout(() => {
    readingOperationTimer = 0;
    const startIndex = readingOperationStartIndex;
    readingOperationStartIndex = null;
    if (startIndex === null || startIndex === reader.currentIndex) return;
    logRuntimeOperation(
      '滚动阅读',
      `${reader.currentBook?.title || '作品'} · 第 ${startIndex + 1} 页 → 第 ${reader.currentIndex + 1} 页`
    );
  }, 700);
}

function findMangaPageIndex(probe: number): number {
  let low = 0;
  let high = mangaPageOffsets.length - 1;
  let result = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (mangaPageOffsets[middle] <= probe) {
      result = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return result;
}

function mangaPrefetchAhead() {
  const speed = Math.abs(mangaScrollVelocity);
  if (speed >= 4200) return 10;
  if (speed >= 2000) return 8;
  if (speed >= 650) return 5;
  return 2;
}

function syncMangaScrollPosition() {
  if (disposed || !isManga.value || reader.currentBook?.id !== mountedBookId) return;
  const root = scrollRoot.value;
  if (!root || reader.activePages.length === 0) return;
  // 恢复旧进度时先不要用滚动容器的初始 top 覆盖 currentIndex。
  if (restoringMangaProgress || props.opening) return;

  ensureMangaOffsets();
  if (!hasValidMangaOffsets()) {
    enqueueMangaDecode(reader.currentIndex, { force: true });
    return;
  }
  const nextIndex = webtoonIndexAtTop(root, root.scrollTop);

  if (Math.abs(mangaScrollVelocity) > 80) {
    lastMangaDirection = mangaScrollVelocity < 0 ? -1 : 1;
  }
  const visible = getMangaVisibleRange();
  for (let index = visible.start; index <= visible.end; index++) {
    enqueueMangaDecode(index);
  }
  const ahead = mangaPrefetchAhead();
  for (let offset = 1; offset <= ahead; offset++) {
    const index = nextIndex + lastMangaDirection * offset;
    if (index >= 0 && index < reader.activePages.length) {
      enqueueMangaDecode(index);
    }
  }
  releaseFarMangaImages();

  if (nextIndex !== reader.currentIndex) {
    const previousIndex = reader.currentIndex;
    reader.currentIndex = nextIndex;
    scheduleReadingOperationLog(previousIndex);
    reader.pageIndicator = `${nextIndex + 1} / ${reader.activePages.length}`;
    reader.sliderValue = nextIndex;
    if (!props.opening) reader.touchProgress();
    releaseFarWebtoonPages(nextIndex);
  }
}

// 章节位置只在尺寸变化时量一次，滚动时用二分查找当前章。
// 之前每帧 querySelectorAll + 逐章 getBoundingClientRect，长篇小说会把主线程吃满。
function measureNovelOffsets() {
  const root = scrollRoot.value;
  if (!root || disposed || isManga.value) {
    novelOffsets = [];
    return;
  }
  const sections = root.querySelectorAll('section[data-novel-section]');
  const rootTop = root.getBoundingClientRect().top;
  const scrollTop = root.scrollTop;
  novelOffsets = Array.from(sections, section => section.getBoundingClientRect().top - rootTop + scrollTop);
  syncWebtoonSectionRatios();
}

function scheduleNovelOffsetMeasure() {
  if (disposed || isManga.value || novelOffsetFrame) return;
  novelOffsetFrame = requestAnimationFrame(() => {
    novelOffsetFrame = 0;
    measureNovelOffsets();
  });
}

function ensureNovelOffsets() {
  if (novelOffsets.length !== reader.activePages.length) measureNovelOffsets();
}

function findNovelSectionIndex(probe: number) {
  let low = 0;
  let high = novelOffsets.length - 1;
  let result = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (novelOffsets[middle] <= probe) {
      result = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return result;
}

function webtoonIndexAtTop(root: HTMLElement, top: number) {
  const maxTop = Math.max(0, root.scrollHeight - root.clientHeight);
  // 末章较短时可能始终到不了阅读线，滚到底部仍应记到最后一章。
  if (maxTop > 2 && top >= maxTop - 2) return reader.activePages.length - 1;
  const probe = top + root.clientHeight * 0.45;
  return isManga.value ? findMangaPageIndex(probe) : findNovelSectionIndex(probe);
}

function syncNovelScrollPosition() {
  if (disposed || reader.currentBook?.id !== mountedBookId) return;
  const root = scrollRoot.value;
  if (!root || isManga.value || reader.activePages.length === 0) return;

  ensureNovelOffsets();
  const nextIndex = webtoonIndexAtTop(root, root.scrollTop);

  if (nextIndex === reader.currentIndex) return;
  const previousIndex = reader.currentIndex;
  reader.currentIndex = nextIndex;
  if (reader.currentBook?.format === 'chm') {
    const targetPage = reader.activePages[nextIndex];
    const chapterIndex = typeof targetPage?.chapterIndex === 'number' ? targetPage.chapterIndex : nextIndex;
    if (reader.currentBook.chapters?.[chapterIndex]?.chmLazy) {
      void reader.ensureChmChapterReady?.(chapterIndex);
    }
  }
  scheduleReadingOperationLog(previousIndex);
  reader.pageIndicator = `${nextIndex + 1} / ${reader.activePages.length}`;
  reader.sliderValue = nextIndex;
  if (!props.opening) reader.touchProgress();
}

function onScroll() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    const root = scrollRoot.value;
    if (root) {
      const now = performance.now();
      const top = root.scrollTop;
      const elapsed = now - lastScrollAt;
      if (elapsed > 0) mangaScrollVelocity = (top - lastScrollTop) / elapsed * 1000;
      lastScrollTop = top;
      lastScrollAt = now;
    }
    syncScrollBounds();
    if (isManga.value) syncMangaScrollPosition();
    else syncNovelScrollPosition();
  });
}

function syncWebtoonScrollRatio() {
  const root = scrollRoot.value;
  if (!root || disposed || reader.currentBook?.id !== mountedBookId) return;
  const maxTop = Math.max(0, root.scrollHeight - root.clientHeight);
  reader.webtoonScrollRatio = maxTop > 0 ? Math.min(1, Math.max(0, root.scrollTop / maxTop)) : 0;
}

function syncWebtoonSectionRatios() {
  const root = scrollRoot.value;
  if (!root || disposed || reader.currentBook?.id !== mountedBookId) return;
  const offsets = novelOffsets;
  if (!offsets.length || offsets.length !== reader.activePages.length) {
    reader.webtoonSectionRatios = [];
    return;
  }
  const maxTop = Math.max(0, root.scrollHeight - root.clientHeight);
  if (maxTop <= 0) {
    reader.webtoonSectionRatios = offsets.map((_, idx) => (offsets.length > 1 ? idx / (offsets.length - 1) : 0));
    return;
  }
  const paddingTop = parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
  reader.webtoonSectionRatios = offsets.map((offset, idx) => (
    idx === 0 ? 0 : Math.min(1, Math.max(0, (offset - paddingTop) / maxTop))
  ));
}

function syncScrollBounds() {
  const root = scrollRoot.value;
  if (!root || disposed || reader.currentBook?.id !== mountedBookId) return;
  syncWebtoonScrollRatio();
  if (isManga.value && (!lastMangaImage || !lastMangaImage.isConnected)) {
    lastMangaImage = root.querySelector(`img[data-lazy-index="${reader.activePages.length - 1}"]`);
  }
  const atStart = root.scrollTop <= 2;
  const atEnd = root.scrollTop + root.clientHeight >= root.scrollHeight - 2
    && (!isManga.value || !!(lastMangaImage?.complete && lastMangaImage.naturalHeight));
  const previous = reader.webtoonBounds;
  if (previous.atStart === atStart && previous.atEnd === atEnd) return;
  reader.webtoonBounds = { atStart, atEnd };
}

function onContentLoad() {
  syncScrollBounds();
  if (isManga.value) {
    if (!mangaHasStableLayout) scheduleMangaOffsetMeasure();
  } else {
    scheduleNovelOffsetMeasure();
  }
}

function scrollToSection(index: number, behavior: ScrollBehavior = 'auto') {
  const root = scrollRoot.value;
  if (!root) return;
  const normalizedBehavior: ScrollBehavior = behavior === 'smooth' ? 'smooth' : 'auto';
  cancelQueuedWebtoonScroll();
  if (isManga.value) {
    if (normalizedBehavior !== 'smooth') {
      ensureMangaOffsets();
      if (hasValidMangaOffsets() && Number.isFinite(mangaPageOffsets[index])) {
        const paddingTop = parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
        const top = Math.max(0, mangaPageOffsets[index] - paddingTop);
        if (typeof root.scrollTo === 'function') root.scrollTo({ top, behavior: 'auto' });
        else root.scrollTop = top;
        return;
      }
    }
    const target = root.querySelector('#webtoon-page-' + index);
    if (target) target.scrollIntoView({ behavior: normalizedBehavior, block: 'start' });
    return;
  }
  ensureNovelOffsets();
  if (Number.isFinite(novelOffsets[index])) {
    // scrollTo 不走 scroll-padding，手动减去顶部工具栏预留高度。
    const paddingTop = parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
    const top = Math.max(0, novelOffsets[index] - paddingTop);
    if (typeof root.scrollTo === 'function') root.scrollTo({ top, behavior: normalizedBehavior });
    else root.scrollTop = top;
  }
}

function cancelQueuedWebtoonScroll() {
  if (webtoonScrollTimer) window.clearTimeout(webtoonScrollTimer);
  if (webtoonScrollSettleTimer) window.clearTimeout(webtoonScrollSettleTimer);
  webtoonScrollTimer = 0;
  webtoonScrollSettleTimer = 0;
  webtoonScrollTarget = null;
  webtoonScrollLastAt = 0;
}

// 连续按键 / 滚轮翻页时只累加目标位置，合并成一次平滑滚动，避免动画排队互相打断
function flushWebtoonScroll() {
  const root = scrollRoot.value;
  const target = webtoonScrollTarget;
  if (!root || target === null || disposed) return;
  webtoonScrollLastAt = performance.now();
  const limit = Math.max(0, root.scrollHeight - root.clientHeight);
  root.scrollTo({ top: Math.min(limit, target), behavior: 'smooth' });
  if (webtoonScrollSettleTimer) window.clearTimeout(webtoonScrollSettleTimer);
  webtoonScrollSettleTimer = window.setTimeout(() => {
    webtoonScrollSettleTimer = 0;
    webtoonScrollTarget = null;
  }, WEBTOON_SCROLL_SETTLE);
}

function queueWebtoonScroll(direction: number) {
  const root = scrollRoot.value;
  if (!root || disposed) return;
  if (webtoonScrollSettleTimer) window.clearTimeout(webtoonScrollSettleTimer);
  webtoonScrollSettleTimer = 0;
  const maxTop = Math.max(0, root.scrollHeight - root.clientHeight);
  const base = webtoonScrollTarget ?? root.scrollTop;
  webtoonScrollTarget = Math.min(maxTop, Math.max(0, base + direction * root.clientHeight * 0.88));
  const elapsed = performance.now() - webtoonScrollLastAt;
  if (elapsed >= WEBTOON_SCROLL_INTERVAL) {
    flushWebtoonScroll();
    return;
  }
  if (!webtoonScrollTimer) {
    webtoonScrollTimer = window.setTimeout(() => {
      webtoonScrollTimer = 0;
      flushWebtoonScroll();
    }, WEBTOON_SCROLL_INTERVAL - elapsed);
  }
}

function findAnchorInSection(section: Element | null | undefined, fragment: string): HTMLElement | null {
  if (!section || !fragment) return null;
  for (const host of section.querySelectorAll<HTMLElement>('.epub-shadow-host, .epub-column-host')) {
    const match = Array.from(host.shadowRoot?.querySelectorAll<HTMLElement>('[id]') || [])
      .find(element => element.id === fragment);
    if (match) return match;
  }
  return Array.from(section.querySelectorAll<HTMLElement>('[id], a[name]'))
    .find(element => element.id === fragment || element.getAttribute('name') === fragment) ?? null;
}

onMounted(() => {
  syncEpubUserOptions();
  const total = reader.activePages.length;
  reader.pageIndicator = `${reader.currentIndex + 1} / ${total}`;
  reader.sliderValue = reader.currentIndex;
  scrollRoot.value!.addEventListener('scroll', onScroll, { passive: true });
  scrollRoot.value!.addEventListener('load', onContentLoad, true);
  boundsObserver = new ResizeObserver(() => {
    syncScrollBounds();
    if (isManga.value) scheduleMangaOffsetMeasure();
    else scheduleNovelOffsetMeasure();
  });
  boundsObserver.observe(scrollRoot.value!);
  if (!isManga.value && novelContent.value) {
    novelContentObserver = new ResizeObserver(() => {
      syncScrollBounds();
      scheduleNovelOffsetMeasure();
    });
    novelContentObserver.observe(novelContent.value);
  }

  // 注册滚动入口：store 的翻页 / 滑条动作在条漫模式下转成滚动
  reader.webtoonScrollBy = queueWebtoonScroll;
  reader.webtoonScrollTo = (idx: number, fragment?: string) => {
    const section = scrollRoot.value?.querySelector(`#webtoon-page-${idx}`);
    const anchor = fragment ? findAnchorInSection(section, fragment) : null;
    const root = scrollRoot.value;
    if (anchor && root) {
      const padding = parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
      root.scrollTo({ top: Math.max(0, root.scrollTop + anchor.getBoundingClientRect().top - root.getBoundingClientRect().top - padding), behavior: 'auto' });
    } else scrollToSection(idx, 'smooth');
  };
  reader.webtoonScrollToRatio = (ratio: number) => {
    const root = scrollRoot.value;
    if (!root || disposed) return;
    cancelQueuedWebtoonScroll();
    const clamped = Math.min(1, Math.max(0, ratio));
    const maxTop = Math.max(0, root.scrollHeight - root.clientHeight);
    const top = clamped * maxTop;
    if (typeof root.scrollTo === 'function') root.scrollTo({ top, behavior: 'auto' });
    else root.scrollTop = top;
    syncScrollBounds();
    if (isManga.value) syncMangaScrollPosition();
    else syncNovelScrollPosition();
  };
  reader.webtoonIndexAtRatio = (ratio: number) => {
    const root = scrollRoot.value;
    if (!root || disposed || reader.currentBook?.id !== mountedBookId) return reader.currentIndex;
    const maxTop = Math.max(0, root.scrollHeight - root.clientHeight);
    if (isManga.value && !hasValidMangaOffsets()) {
      return Math.round(ratio * Math.max(0, reader.activePages.length - 1));
    }
    return webtoonIndexAtTop(root, ratio * maxTop);
  };

  if (isManga.value) {
    mangaImages = Array.from(scrollRoot.value!.querySelectorAll('img[data-lazy-index]'));
    lastMangaImage = scrollRoot.value!.querySelector(`img[data-lazy-index="${total - 1}"]`);
    measureMangaOffsets();
    // 条漫恢复进度时先把容器滚到目标页，再建立观察器，避免启动时抢解第一页。
    if (initialMangaIndex > 0) {
      scrollToSection(initialMangaIndex, 'auto');
      restoringMangaProgress = false;
      measureMangaOffsets();
    }
    reader.webtoonObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (disposed || reader.currentBook?.id !== mountedBookId) return;
        const lazyIndex = parseInt(entry.target.getAttribute('data-lazy-index') as string, 10);
        if (!Number.isInteger(lazyIndex)) return;
        if (!entry.isIntersecting || props.opening) return;
        enqueueMangaDecode(lazyIndex);
      });
    }, { root: scrollRoot.value, rootMargin: '1600px 0px', threshold: 0.01 });

    scrollRoot.value!.querySelectorAll('img[data-lazy-index]').forEach(img => (reader.webtoonObserver as IntersectionObserver).observe(img));
    lastScrollTop = scrollRoot.value!.scrollTop;
    lastScrollAt = performance.now();
    enqueueMangaDecode(initialMangaIndex, { force: true });
    scheduleOpeningRecheck();
    syncMangaScrollPosition();
  }

  // 挂载后的 DOM 已可测量，必须在首次绘制前恢复位置；延时恢复会先露出卷首再跳动。
  if (!isManga.value && reader.currentIndex > 0) {
    measureNovelOffsets();
    scrollToSection(reader.currentIndex, 'auto');
    syncNovelScrollPosition();
  } else if (!isManga.value) {
    scheduleNovelOffsetMeasure();
    syncNovelScrollPosition();
  }
  syncScrollBounds();
  if (!isManga.value) {
    if (props.opening && novelContent.value && scrollRoot.value) {
      const cover = reader.currentIndex === 0
        ? standaloneCover(novelContent.value.querySelector('.epub-content, .epub-shadow-host'))
        : null;
      void decodeVisibleReaderImages(novelContent.value, scrollRoot.value).then(() => reportFirstFrame(true, cover));
    } else reportFirstFrame(true);
  }
});

watch(
  () => [
    reader.layoutConfig.followBookLayout,
    reader.layoutConfig.fontSize,
    reader.layoutConfig.fontFamily,
    reader.layoutConfig.latinFontFamily,
    reader.layoutConfig.lineHeight,
    theme.readerSurfaceMode,
    theme.surfaceMode,
    theme.effectiveSurfaceMode,
    theme.themeColor
  ],
  syncEpubUserOptions,
  { flush: 'post' }
);

watch(() => reader.layoutConfig.followBookLayout, async (_value, _previous, onCleanup) => {
  const root = scrollRoot.value;
  if (!root || isManga.value || disposed || props.opening) return;
  measureNovelOffsets();
  if (!novelOffsets.length) return;
  const readingLine = root.clientHeight * 0.45;
  const probe = root.scrollTop + readingLine;
  const index = findNovelSectionIndex(probe);
  const start = novelOffsets[index];
  const end = novelOffsets[index + 1] ?? root.scrollHeight;
  const ratio = Math.max(0, Math.min(0.99, (probe - start) / Math.max(1, end - start)));

  let cancelled = false;
  onCleanup(() => { cancelled = true; });
  await nextTick();
  if (cancelled || disposed || scrollRoot.value !== root) return;
  measureNovelOffsets();
  const nextStart = novelOffsets[index];
  if (!Number.isFinite(nextStart)) return;
  const nextEnd = novelOffsets[index + 1] ?? root.scrollHeight;
  const top = Math.max(0, nextStart + ratio * (nextEnd - nextStart) - readingLine);
  if (typeof root.scrollTo === 'function') root.scrollTo({ top, behavior: 'auto' });
  else root.scrollTop = top;
  syncScrollBounds();
});

watch(
  () => reader.layoutConfig.webtoonFit,
  () => {
    if (!isManga.value) return;
    scheduleMangaOffsetMeasure();
  }
);

watch(
  () => reader.layoutConfig.imageEnhance,
  () => {
    if (!IMAGE_ENHANCE_ENABLED || !isManga.value || disposed) return;
    enhanceGeneration++;
    const visible = getMangaVisibleRange();
    for (const index of mangaLoadedIndexes) {
      const priority: TaskPriority = index >= visible.start && index <= visible.end ? 'high' : 'low';
      syncWebtoonImageEnhancement(index, mangaImages[index], priority);
    }
  }
);

watch(() => props.opening, opening => {
  if (!opening) {
    if (isManga.value) syncMangaScrollPosition();
    reader.touchProgress();
  }
});

onBeforeUnmount(() => {
  disposed = true;
  enhanceGeneration++;
  if (readingOperationTimer) window.clearTimeout(readingOperationTimer);
  boundsObserver?.disconnect();
  novelContentObserver?.disconnect();
  if (scrollRoot.value) {
    scrollRoot.value.removeEventListener('scroll', onScroll);
    scrollRoot.value.removeEventListener('load', onContentLoad, true);
  }
  if (scrollFrame) cancelAnimationFrame(scrollFrame);
  scrollFrame = 0;
  cancelQueuedWebtoonScroll();
  if (novelOffsetFrame) cancelAnimationFrame(novelOffsetFrame);
  novelOffsetFrame = 0;
  if (mangaOffsetFrame) cancelAnimationFrame(mangaOffsetFrame);
  mangaOffsetFrame = 0;
  novelOffsets = [];
  mangaPageOffsets = [];
  mangaImages = [];
  mangaDecodeQueue.clear();
  mangaDecoding.clear();
  mangaLoadedIndexes.clear();
  mangaDecodeActive = 0;
  if (reader.webtoonObserver) {
    reader.webtoonObserver.disconnect();
    reader.webtoonObserver = null;
  }
  stopOpeningRecheck();
  reader.webtoonScrollBy = null;
  reader.webtoonScrollTo = null;
  reader.webtoonScrollToRatio = null;
  reader.webtoonIndexAtRatio = null;
  reader.webtoonScrollRatio = null;
  reader.webtoonSectionRatios = [];
});
</script>
