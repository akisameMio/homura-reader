<template>
  <div class="relative w-full h-full">
    <!-- Manga: 纵向条漫瀑布流，图片懒加载 -->
    <div
      v-if="isManga"
      ref="scrollRoot"
      data-reader-scroll
      :data-webtoon-fit="reader.layoutConfig.webtoonFit"
      class="no-scrollbar w-full h-full overscroll-contain touch-pan-y flex flex-col items-center"
      style="overflow-y: auto; overflow-anchor: none; padding-block: 8px; scroll-padding-top: calc(3.5rem + env(safe-area-inset-top)); scroll-padding-bottom: calc(4.5rem + env(safe-area-inset-bottom));"
    >
      <div class="shrink-0" :style="{ height: `${mangaSpacers.top}px` }" aria-hidden="true"></div>
      <div
        v-for="{ page: p, index: idx, height } in visibleMangaPages"
        :key="idx"
        :id="'webtoon-page-' + idx"
        :data-page-label="t('第 {0} 页', { 0: p.pageNumber })"
        class="webtoon-page w-full flex flex-col items-center justify-center shrink-0"
        :style="{ height: `${height}px`, minHeight: 0, marginBottom: `${MANGA_PAGE_GAP}px` }"
      >
        <img
          :data-lazy-index="idx"
          :width="p.imageWidth || undefined"
          :height="p.imageHeight || undefined"
          class="manga-page-img block h-full object-contain bg-[var(--bg-card)] shadow-[0_1px_3px_color-mix(in_oklab,var(--md-shadow-color-soft)_24%,transparent)] rounded-sm select-none"
          :style="{ width: mangaImageWidth(p) }"
          :alt="t('第 {0} 页', { 0: p.pageNumber })"
          crossorigin="anonymous"
          decoding="async"
          draggable="false"
        />
      </div>
      <div class="shrink-0" :style="{ height: `${mangaSpacers.bottom}px` }" aria-hidden="true"></div>
      <div v-show="mangaSpacers.atEnd" ref="mangaFooter" class="shrink-0" style="height: calc(4.5rem + env(safe-area-inset-bottom));" aria-hidden="true"></div>
    </div>

    <!-- Novel: 长卷连续滚动 -->
    <div
      v-else
      ref="scrollRoot"
      data-reader-scroll
      class="no-scrollbar w-full h-full overscroll-contain touch-pan-y py-4 px-3 sm:px-2"
      style="overflow-y: auto; scroll-padding-top: calc(3.5rem + env(safe-area-inset-top)); scroll-padding-bottom: calc(4.5rem + env(safe-area-inset-bottom));"
    >
      <div
        ref="novelContent"
        :style="novelContentStyle"
        :class="{ 'bg-[var(--md-reader-paper)]': !hasBackground }"
        class="relative mx-auto border-[0.5px] border-[var(--md-reader-rule)] rounded-[16px] p-5 sm:p-12 space-y-8"
        @contextmenu="onNovelContextMenu"
        @dblclick="onNovelDblClick"
        @pointermove="onNovelPointerMove"
        @pointerleave="clearTtsHoverPreview"
      >
        <TtsHoverPreviewOverlay
          style="z-index: 9"
          variant="active"
          :rects="ttsActiveHighlight.rects"
          :preview-key="ttsActiveHighlight.key"
          :immediate="ttsActiveHighlight.immediate"
        />
        <TtsHoverPreviewOverlay
          style="z-index: 10"
          :rects="ttsHoverPreview.rects"
          :preview-key="ttsHoverPreview.key"
        />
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
            @tts-highlight="onShadowTtsHighlight"
          />
          <div v-else class="epub-content md-reader-prose select-text" :data-chapter-index="p.chapterIndex" @click="onContentLink" v-html="p.html"></div>
        </section>
      </div>
      <div class="shrink-0" style="height: calc(4.5rem + env(safe-area-inset-bottom));" aria-hidden="true"></div>
    </div>

    <ReaderFooter />
    <TtsContextMenu
      :open="ttsMenu.open"
      :x="ttsMenu.x"
      :y="ttsMenu.y"
      @start="startTtsFromContextMenu"
      @close="closeTtsContextMenu"
    />
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 纵向条漫 / 长卷滚动视图
   ----------------------------------------------------------------------------
   漫画由滚动窗口驱动解码队列；小说整卷直出。滚动位置实时回写 currentIndex。
   ========================================================================== */

import { shallowRef, computed, nextTick, onMounted, onBeforeUnmount, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useThemeStore } from '../stores/theme.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useUiStore } from '../stores/ui.ts';
import { applyTtsHighlight, clearTtsHighlights, collectActiveTtsHighlightRects, isPointInHoverRects, resolveSegmentRectsAtPoint, resolveSegmentTextAtPoint, resolveSegmentTextFromNode, type TtsHoverRect } from '../services/ttsHighlight.ts';
import { decodePageImage, releaseDistantPageUrls, type MangaPageItem } from '../services/pagination.ts';
import { shouldUseEpubShadow, resolveEpubUserOptions } from '../services/epubColumns.ts';
import type { EpubUserOverrideOptions } from '../services/epubCss.ts';
import { resolveProseStyle } from '../services/readerLayout.ts';
import { WebtoonPageHeights } from '../services/webtoonPageHeights.ts';
import { logRuntimeOperation } from '../services/runtimeLogs.ts';
import { decodeVisibleReaderImages, standaloneCover } from '../services/readerTransition.ts';
import { clearOriginalImageSource, enhanceImageElement, getOriginalImageSource, IMAGE_ENHANCE_ENABLED, restoreOriginalImageElement } from '../services/imageUpscaler.ts';
import type { TaskPriority } from '../services/priorityQueue.ts';
import type { Book, ReaderPage } from '../types.ts';
import EpubScrollChapter from './EpubScrollChapter.vue';
import ReaderFooter from './ReaderFooter.vue';
import TtsContextMenu from './TtsContextMenu.vue';
import TtsHoverPreviewOverlay from './TtsHoverPreviewOverlay.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const MANGA_DECODE_CONCURRENCY = 2;
const MANGA_OVERSCAN = 8;
const MANGA_PAGE_GAP = 8;
const MANGA_ROOT_PADDING = 8;
const MANGA_SEGMENT_HEIGHT = 16_000_000;
const MANGA_SEGMENT_MARGIN = 200_000;
// 窄屏也保留档位差异，避免三个页边距都被视口截成同一值。
const NOVEL_SCROLL_WIDTHS: Record<string, string> = {
  wide: 'min(90%, 660px)',
  normal: 'min(95%, 720px)',
  narrow: 'min(100%, 1024px)'
};

const props = defineProps({ hasBackground: Boolean, opening: Boolean });
const emit = defineEmits<{ 'first-frame': [book: Book, ready: boolean, cover?: HTMLImageElement | null] }>();
const reader = useReaderStore();
const theme = useThemeStore();
const tts = useTtsStore();
const ui = useUiStore();

const ttsMenu = shallowRef<{ open: boolean; x: number; y: number; chapterIndex: number; textPrefix: string }>({
  open: false,
  x: 0,
  y: 0,
  chapterIndex: 0,
  textPrefix: ''
});
const ttsHoverPreview = shallowRef<{ key: string; rects: TtsHoverRect[] }>({ key: '', rects: [] });
const ttsActiveHighlight = shallowRef<{ key: string; rects: TtsHoverRect[]; immediate: boolean }>({ key: '', rects: [], immediate: false });
let ttsHoverRaf = 0;
let ttsHoverPending: { x: number; y: number; target: Element | null; path: EventTarget[] } | null = null;
let ttsHoverClientRects: TtsHoverRect[] = [];
let ttsActiveSyncRaf = 0;
let ttsActiveSyncImmediate = false;

function clearTtsHoverPreview() {
  if (ttsHoverRaf) {
    cancelAnimationFrame(ttsHoverRaf);
    ttsHoverRaf = 0;
  }
  ttsHoverPending = null;
  ttsHoverClientRects = [];
  if (ttsHoverPreview.value.key || ttsHoverPreview.value.rects.length) {
    ttsHoverPreview.value = { key: '', rects: [] };
  }
}

function clearTtsActiveHighlight(immediate = false) {
  if (ttsActiveSyncRaf) {
    cancelAnimationFrame(ttsActiveSyncRaf);
    ttsActiveSyncRaf = 0;
  }
  ttsActiveSyncImmediate = false;
  if (ttsActiveHighlight.value.key || ttsActiveHighlight.value.rects.length) {
    ttsActiveHighlight.value = { key: '', rects: [], immediate };
  }
}

function syncTtsActiveHighlight(immediate = false) {
  if (isManga.value || disposed || !novelContent.value || !tts.isActive || tts.bookId !== mountedBookId || !tts.currentText) {
    clearTtsActiveHighlight(immediate);
    return;
  }
  const contentRect = novelContent.value.getBoundingClientRect();
  if (contentRect.width <= 0 || contentRect.height <= 0) {
    clearTtsActiveHighlight(immediate);
    return;
  }
  const chapterIndex = tts.chapterIndex;
  const shadowHost = novelContent.value.querySelector<HTMLElement>(`.epub-shadow-host[data-chapter-index="${chapterIndex}"]`);
  const targetRoot: Element | ShadowRoot | null = shadowHost?.shadowRoot
    ?? novelContent.value.querySelector<HTMLElement>(`.md-reader-prose[data-chapter-index="${chapterIndex}"]`);
  if (!targetRoot) {
    clearTtsActiveHighlight(immediate);
    return;
  }
  const rects = collectActiveTtsHighlightRects(targetRoot, { verticalText: false });
  if (!rects.length) {
    clearTtsActiveHighlight(immediate);
    return;
  }
  const localRects = rects.map(r => ({
    left: r.left - contentRect.left,
    top: r.top - contentRect.top,
    width: r.width,
    height: r.height
  }));
  ttsActiveHighlight.value = {
    key: `${chapterIndex}:${tts.currentText}`,
    rects: localRects,
    immediate
  };
}

function scheduleTtsActiveHighlightSync(immediate = false) {
  if (!tts.isActive) {
    clearTtsActiveHighlight(immediate);
    return;
  }
  if (immediate) ttsActiveSyncImmediate = true;
  if (ttsActiveSyncRaf) return;
  ttsActiveSyncRaf = requestAnimationFrame(() => {
    ttsActiveSyncRaf = 0;
    const snap = ttsActiveSyncImmediate;
    ttsActiveSyncImmediate = false;
    syncTtsActiveHighlight(snap);
  });
}
let programmaticScrollUntil = 0;
let lastUserScrollInputAt = 0;
let activeHighlightEl: Element | null = null;
let lastHighlightedChapterEl: Element | null = null;

function closeTtsContextMenu() {
  if (!ttsMenu.value.open) return;
  ttsMenu.value = { ...ttsMenu.value, open: false };
}

function startTtsFromContextMenu() {
  const { chapterIndex, textPrefix } = ttsMenu.value;
  closeTtsContextMenu();
  void tts.startFromTextPrefix(chapterIndex, textPrefix);
}

function onUserScrollIntent() {
  lastUserScrollInputAt = performance.now();
}

function scrollHighlightElementIntoView(el: Element | null) {
  if (!el || !scrollRoot.value || isManga.value || disposed) return;
  if (!tts.isActive || tts.bookId !== mountedBookId || tts.followPaused) return;
  const root = scrollRoot.value;
  const rootRect = root.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const topPad = 88;
  const bottomPad = 140;
  if (elRect.top >= rootRect.top + topPad && elRect.bottom <= rootRect.bottom - bottomPad) {
    return;
  }
  const desiredOffset = root.scrollTop + (elRect.top - rootRect.top) - Math.max(topPad, root.clientHeight * 0.28);
  const top = Math.max(0, desiredOffset);
  programmaticScrollUntil = performance.now() + 900;
  if (typeof root.scrollTo === 'function') root.scrollTo({ top, behavior: 'smooth' });
  else root.scrollTop = top;
}

function isHighlightVisibleInScrollViewport(root: HTMLElement, el: Element): boolean {
  if (!el.isConnected) return false;
  const rootRect = root.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  if (elRect.height <= 0 && elRect.width <= 0) return false;
  const edgePad = Math.min(24, rootRect.height * 0.1);
  return elRect.bottom > rootRect.top + edgePad && elRect.top < rootRect.bottom - edgePad;
}

function maybeResumeTtsFollowIfHighlightVisible() {
  if (isManga.value || !tts.isActive || tts.bookId !== mountedBookId || !tts.followPaused) return;
  const root = scrollRoot.value;
  if (!root || !activeHighlightEl) return;
  if (isHighlightVisibleInScrollViewport(root, activeHighlightEl)) {
    tts.setFollowPaused(false);
  }
}

function onShadowTtsHighlight(payload: { chapterIndex: number; element: Element | null }) {
  if (payload.chapterIndex !== tts.chapterIndex) {
    if (lastHighlightedChapterEl && !payload.element) return;
    return;
  }
  activeHighlightEl = payload.element;
  if (payload.element) {
    void nextTick(() => {
      maybeResumeTtsFollowIfHighlightVisible();
      scrollHighlightElementIntoView(payload.element);
      scheduleTtsActiveHighlightSync(false);
    });
  } else {
    clearTtsActiveHighlight(false);
  }
}

function syncPlainNovelTtsHighlight() {
  if (isManga.value || !novelContent.value) return;
  if (lastHighlightedChapterEl) {
    clearTtsHighlights(lastHighlightedChapterEl);
    lastHighlightedChapterEl = null;
  }
  const shouldHighlight = tts.isActive
    && tts.bookId === mountedBookId
    && Boolean(tts.currentText);
  if (!shouldHighlight) {
    activeHighlightEl = null;
    clearTtsActiveHighlight(false);
    return;
  }
  const chapterEl = novelContent.value.querySelector<HTMLElement>(
    `.md-reader-prose[data-chapter-index="${tts.chapterIndex}"]`
  );
  if (!chapterEl) return;
  const hit = applyTtsHighlight(chapterEl, tts.currentText, {
    preferRubyText: tts.settings.preferRubyText
  });
  lastHighlightedChapterEl = chapterEl;
  const hitEl = hit ? (hit instanceof Element ? hit : hit.startContainer.parentElement) : null;
  activeHighlightEl = hitEl;
  if (hitEl) {
    void nextTick(() => {
      maybeResumeTtsFollowIfHighlightVisible();
      scrollHighlightElementIntoView(hitEl);
      scheduleTtsActiveHighlightSync(false);
    });
  } else {
    clearTtsActiveHighlight(false);
  }
}

function checkTtsFollowPausedByUserScroll() {
  if (isManga.value || !tts.isActive || tts.bookId !== mountedBookId) return;
  const root = scrollRoot.value;
  if (!root || !activeHighlightEl) return;
  if (tts.followPaused) {
    maybeResumeTtsFollowIfHighlightVisible();
    return;
  }
  const now = performance.now();
  if (now <= programmaticScrollUntil) return;
  if (now - lastUserScrollInputAt > 1200) return;
  const rootRect = root.getBoundingClientRect();
  const elRect = activeHighlightEl.getBoundingClientRect();
  const threshold = root.clientHeight * 0.65;
  if (elRect.bottom < rootRect.top - threshold || elRect.top > rootRect.bottom + threshold) {
    tts.setFollowPaused(true);
  }
}

function resolveNovelTextHitFromEvent(event: MouseEvent): { chapterIndex: number; textPrefix: string } | null {
  if (isManga.value || !novelContent.value || !reader.currentBook) return null;
  const target = event.target as Element | null;
  if (!target) return null;
  const preferRubyText = tts.settings.preferRubyText;

  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const shadowHost = path.find(
    (node): node is HTMLElement => node instanceof HTMLElement && node.classList.contains('epub-shadow-host')
  );
  if (shadowHost?.shadowRoot) {
    const shadow = shadowHost.shadowRoot;
    const chapterIndex = Number(shadowHost.getAttribute('data-chapter-index'));
    if (!Number.isInteger(chapterIndex) || chapterIndex < 0) return null;
    const textPrefix = resolveSegmentTextAtPoint(shadow, event.clientX, event.clientY, { preferRubyText })
      || resolveSegmentTextFromNode(path[0] instanceof Node && shadow.contains(path[0]) ? path[0] : null, shadow, { preferRubyText });
    if (!textPrefix) return null;
    return { chapterIndex, textPrefix };
  }

  const prose = target.closest<HTMLElement>('.md-reader-prose[data-chapter-index]');
  if (!prose) return null;
  const chapterIndex = Number(prose.getAttribute('data-chapter-index'));
  if (!Number.isInteger(chapterIndex) || chapterIndex < 0) return null;
  const textPrefix = resolveSegmentTextAtPoint(prose, event.clientX, event.clientY, { preferRubyText })
    || resolveSegmentTextFromNode(target, prose, { preferRubyText });
  if (!textPrefix) return null;
  return { chapterIndex, textPrefix };
}

function isNovelTtsHoverActive(): boolean {
  return !isManga.value
    && Boolean(reader.currentBook?.id)
    && !reader.openingBook
    && !ui.readerDrawerOpen
    && !ui.imagePreview
    && !ttsMenu.value.open
    && tts.isActive
    && tts.bookId === reader.currentBook?.id;
}

function resolveNovelTextRectsAtPoint(
  x: number,
  y: number,
  target: Element | null,
  path: EventTarget[]
): { chapterIndex: number; textPrefix: string; rects: TtsHoverRect[]; isSpeakingActive: boolean } | null {
  if (!novelContent.value || !target) return null;
  const preferRubyText = tts.settings.preferRubyText;

  const shadowHost = path.find(
    (node): node is HTMLElement => node instanceof HTMLElement && node.classList.contains('epub-shadow-host')
  );
  if (shadowHost?.shadowRoot) {
    const chapterIndex = Number(shadowHost.getAttribute('data-chapter-index'));
    if (!Number.isInteger(chapterIndex) || chapterIndex < 0) return null;
    const result = resolveSegmentRectsAtPoint(shadowHost.shadowRoot, x, y, { preferRubyText });
    if (!result) return null;
    return { chapterIndex, ...result };
  }

  const prose = target.closest<HTMLElement>('.md-reader-prose[data-chapter-index]');
  if (!prose) return null;
  const chapterIndex = Number(prose.getAttribute('data-chapter-index'));
  if (!Number.isInteger(chapterIndex) || chapterIndex < 0) return null;
  const result = resolveSegmentRectsAtPoint(prose, x, y, { preferRubyText });
  if (!result) return null;
  return { chapterIndex, ...result };
}

function runNovelTtsHoverProbe() {
  ttsHoverRaf = 0;
  const pending = ttsHoverPending;
  ttsHoverPending = null;
  if (!pending || disposed || !isNovelTtsHoverActive() || !novelContent.value) {
    clearTtsHoverPreview();
    return;
  }
  const contentRect = novelContent.value.getBoundingClientRect();
  if (contentRect.width <= 0 || contentRect.height <= 0) {
    clearTtsHoverPreview();
    return;
  }
  const hit = resolveNovelTextRectsAtPoint(pending.x, pending.y, pending.target, pending.path);
  if (!hit || hit.isSpeakingActive || !hit.rects.length) {
    clearTtsHoverPreview();
    return;
  }
  ttsHoverClientRects = hit.rects;
  const nextKey = `${hit.chapterIndex}:${hit.textPrefix}`;
  if (ttsHoverPreview.value.key !== nextKey) {
    const localRects = hit.rects.map(r => ({
      left: r.left - contentRect.left,
      top: r.top - contentRect.top,
      width: r.width,
      height: r.height
    }));
    ttsHoverPreview.value = { key: nextKey, rects: localRects };
  }
}

function onNovelPointerMove(event: PointerEvent) {
  if (event.pointerType !== 'mouse' || event.buttons) return;
  if (!isNovelTtsHoverActive() || findAnchorFromEvent(event)) {
    clearTtsHoverPreview();
    return;
  }
  if (ttsHoverClientRects.length > 0 && isPointInHoverRects(event.clientX, event.clientY, ttsHoverClientRects, 1.5)) {
    return;
  }
  ttsHoverPending = {
    x: event.clientX,
    y: event.clientY,
    target: event.target as Element | null,
    path: typeof event.composedPath === 'function' ? event.composedPath() : []
  };
  if (!ttsHoverRaf) {
    ttsHoverRaf = requestAnimationFrame(runNovelTtsHoverProbe);
  }
}

function onNovelContextMenu(event: MouseEvent) {
  clearTtsHoverPreview();
  const hit = resolveNovelTextHitFromEvent(event);
  if (!hit) return;
  event.preventDefault();
  ttsMenu.value = {
    open: true,
    x: event.clientX,
    y: event.clientY,
    chapterIndex: hit.chapterIndex,
    textPrefix: hit.textPrefix
  };
}

function onNovelDblClick(event: MouseEvent) {
  if (isManga.value || !reader.currentBook?.id || !tts.isActive || tts.bookId !== reader.currentBook.id) return;
  if (findAnchorFromEvent(event)) return;
  const hit = resolveNovelTextHitFromEvent(event);
  if (!hit) return;
  event.preventDefault();
  event.stopPropagation();
  window.getSelection?.()?.removeAllRanges?.();
  closeTtsContextMenu();
  void tts.startFromTextPrefix(hit.chapterIndex, hit.textPrefix);
}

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
  const href = link.getAttribute('href') || '';
  if (typeof reader.tryOpenFootnotePreview !== 'function') {
    void reader.followEpubLink(href, chapterIndex);
    return;
  }
  const result = reader.tryOpenFootnotePreview(link, chapterIndex, { x: event.clientX, y: event.clientY });
  if (result && typeof (result as PromiseLike<boolean>).then === 'function') {
    void (result as PromiseLike<boolean>).then(opened => {
      if (!opened) void reader.followEpubLink(href, chapterIndex);
    });
    return;
  }
  if (!result) void reader.followEpubLink(href, chapterIndex);
}

const scrollRoot = shallowRef<HTMLElement | null>(null);
const novelContent = shallowRef<HTMLElement | null>(null);
const mangaFooter = shallowRef<HTMLElement | null>(null);
let scrollFrame = 0;
let novelOffsetFrame = 0;
let mangaResizeFrame = 0;
let novelOffsets: number[] = [];
const mangaImages = new Map<number, HTMLImageElement>();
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
let disposed = false;
let boundsObserver: ResizeObserver | null = null;
let novelContentObserver: ResizeObserver | null = null;
let enhanceGeneration = 0;

const novelContentStyle = computed(() => ({
  ...resolveProseStyle(reader.layoutConfig),
  maxWidth: NOVEL_SCROLL_WIDTHS[String(reader.layoutConfig.pageMargin)] ?? NOVEL_SCROLL_WIDTHS.normal
}));
const isManga = computed(() => reader.currentBook && reader.currentBook.type === 'manga');
const mangaHeights = shallowRef(new WebtoonPageHeights(0, () => 0));
const mangaHeightRevision = shallowRef(0);
const mangaOrigin = shallowRef(0);
const mangaWindow = shallowRef({ start: 0, end: 0 });
let mangaWidth = 0;
let mangaViewportHeight = 0;
let mangaScreenLimit = 0;
let mangaFit = '';
let mangaPages: ReaderPage[] | null = null;
let mangaFooterHeight = 72;
let pendingMangaTop: number | null = null;
let mangaTopRevision = 0;
let mangaJumpAnchor: { index: number; top: number } | null = null;

const visibleMangaPages = computed(() => {
  void mangaHeightRevision.value;
  const { start, end } = mangaWindow.value;
  return reader.activePages.slice(start, end).map((page, offset) => ({
    page,
    index: start + offset,
    height: mangaHeights.value.height(start + offset) - MANGA_PAGE_GAP
  }));
});

const mangaSpacers = computed(() => {
  void mangaHeightRevision.value;
  const heights = mangaHeights.value;
  const { start, end } = mangaWindow.value;
  const origin = mangaOrigin.value;
  const segmentEnd = Math.min(heights.total, origin + MANGA_SEGMENT_HEIGHT);
  return {
    top: Math.max(0, heights.offset(start) - origin),
    bottom: Math.max(0, segmentEnd - heights.offset(end)),
    atEnd: segmentEnd === heights.total
  };
});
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

function mangaPageSize(page: ReaderPage) {
  const item = page.itemRef as MangaPageItem | undefined;
  return { width: page.imageWidth || item?.imageWidth || 0, height: page.imageHeight || item?.imageHeight || 0 };
}

function fittedMangaWidth(width: number, height: number) {
  if (mangaFit === 'screen') return Math.min(mangaWidth, width, mangaScreenLimit * width / height);
  return Math.min(mangaWidth, mangaFit === 'medium' ? 720 : 1024);
}

function mangaImageWidth(page: ReaderPage) {
  const { width, height } = mangaPageSize(page);
  if (!width || !height) return '100%';
  return `${fittedMangaWidth(width, height)}px`;
}

function mangaPageHeight(page: ReaderPage) {
  const { width, height } = mangaPageSize(page);
  return width && height ? Math.max(1, Math.round(fittedMangaWidth(width, height) * height / width)) : 0;
}

function mangaTop(root: HTMLElement) {
  return pendingMangaTop ?? root.scrollTop + mangaOrigin.value;
}

function mangaMaxTop(root: HTMLElement) {
  return Math.max(0, mangaHeights.value.total + MANGA_ROOT_PADDING * 2 + mangaFooterHeight - root.clientHeight);
}

function findMangaPageIndex(probe: number) {
  return mangaHeights.value.indexAt(probe - MANGA_ROOT_PADDING);
}

function getMangaVisibleRange(top = scrollRoot.value ? mangaTop(scrollRoot.value) : 0) {
  if (!mangaViewportHeight) return { start: initialMangaIndex, end: initialMangaIndex };
  return {
    start: findMangaPageIndex(top),
    end: findMangaPageIndex(top + mangaViewportHeight - 1)
  };
}

function updateMangaWindow(top: number) {
  const { start, end } = getMangaVisibleRange(top);
  const next = {
    start: Math.max(0, start - MANGA_OVERSCAN),
    end: Math.min(mangaHeights.value.count, end + MANGA_OVERSCAN + 1)
  };
  if (next.start !== mangaWindow.value.start || next.end !== mangaWindow.value.end) mangaWindow.value = next;
}

// Chromium 会截断过高的滚动容器。极长正文接近物理边缘时换段，页码和进度仍用整卷坐标。
function updateMangaOrigin(top: number) {
  const origin = mangaOrigin.value;
  const heights = mangaHeights.value;
  const segmentEnd = origin + MANGA_SEGMENT_HEIGHT;
  if ((origin === 0 || top >= origin + MANGA_SEGMENT_MARGIN)
    && (heights.total <= segmentEnd || top + mangaViewportHeight < segmentEnd - MANGA_SEGMENT_MARGIN)) return false;
  const target = Math.max(0, Math.min(top - MANGA_SEGMENT_HEIGHT / 2, heights.total - MANGA_SEGMENT_HEIGHT + MANGA_SEGMENT_MARGIN));
  mangaOrigin.value = heights.offset(heights.indexAt(target));
  return mangaOrigin.value !== origin;
}

function setMangaTop(root: HTMLElement, top: number, pageIndex?: number) {
  const target = Math.max(0, Math.min(mangaMaxTop(root), top));
  pendingMangaTop = target;
  mangaJumpAnchor = pageIndex === undefined ? null : { index: pageIndex, top: target };
  updateMangaOrigin(target);
  updateMangaWindow(target);
  const revision = ++mangaTopRevision;
  void nextTick(() => {
    if (disposed || revision !== mangaTopRevision) return;
    root.scrollTop = target - mangaOrigin.value;
    pendingMangaTop = null;
    if (mangaJumpAnchor) mangaJumpAnchor.top = mangaTop(root);
    lastScrollTop = mangaTop(root);
    lastScrollAt = performance.now();
    syncScrollBounds();
    if (!props.opening) syncMangaScrollPosition();
    else if (mangaLoadedIndexes.has(initialMangaIndex) || !mangaDecoding.has(initialMangaIndex)) pollOpeningMangaFrame();
  });
}

function rebuildMangaHeights() {
  const root = scrollRoot.value;
  if (!root || disposed || !isManga.value) return;
  const width = root.clientWidth || window.innerWidth;
  const height = root.clientHeight;
  const screenLimit = Math.max(1, height - (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) * 6);
  const fit = reader.layoutConfig.webtoonFit;
  const pages = reader.activePages;
  const oldHeights = mangaHeights.value;
  if (mangaWidth === width && mangaViewportHeight === height && mangaFit === fit
    && mangaScreenLimit === screenLimit && mangaPages === pages) return;

  const line = mangaViewportHeight * 0.45;
  const probe = mangaTop(root) + line;
  const anchor = oldHeights.count ? findMangaPageIndex(probe) : initialMangaIndex;
  const anchorOffset = oldHeights.count ? probe - MANGA_ROOT_PADDING - oldHeights.offset(anchor) : 0;
  const fraction = oldHeights.count ? Math.max(0, Math.min(1, anchorOffset / oldHeights.height(anchor))) : 0;
  const wasAtStart = mangaTop(root) <= 2;
  mangaPages = pages;
  mangaWidth = width;
  mangaViewportHeight = height;
  mangaScreenLimit = screenLimit;
  mangaFit = fit;
  mangaFooterHeight = mangaFooter.value?.offsetHeight || mangaFooterHeight;
  let sampleHeight = 0;
  let sampleCount = 0;
  const step = Math.max(1, Math.floor(pages.length / 32));
  for (let index = 0; index < pages.length; index += step) {
    const sample = mangaPageHeight(pages[index]);
    if (sample) {
      sampleHeight += sample;
      sampleCount++;
    }
  }
  const estimate = sampleCount
    ? Math.round(sampleHeight / sampleCount)
    : Math.max(240, Math.round(fittedMangaWidth(width, width * 1.5) * 1.5));
  const heights = new WebtoonPageHeights(pages.length, index => (mangaPageHeight(pages[index]) || estimate) + MANGA_PAGE_GAP);
  mangaHeights.value = heights;
  const index = Math.max(0, Math.min(heights.count - 1, anchor));
  const targetIndex = !oldHeights.count || props.opening ? initialMangaIndex : mangaJumpAnchor?.index;
  if (targetIndex !== undefined) {
    const page = Math.max(0, Math.min(heights.count - 1, targetIndex));
    setMangaTop(root, mangaPageTarget(root, page), page);
  } else {
    const top = MANGA_ROOT_PADDING + heights.offset(index) + heights.height(index) * fraction - height * 0.45;
    setMangaTop(root, wasAtStart ? 0 : top);
  }
}

function mangaPageTarget(root: HTMLElement, index: number) {
  const heights = mangaHeights.value;
  const page = Math.max(0, Math.min(index, heights.count - 1));
  if (page === 0) return 0;
  const padding = parseFloat(getComputedStyle(root).scrollPaddingTop) || 56;
  const line = root.clientHeight * 0.45;
  const lead = Math.max(Math.min(line, padding), line - heights.height(page) / 2);
  return Math.max(0, MANGA_ROOT_PADDING + heights.offset(page) - lead);
}

function releaseFarWebtoonPages() {
  if (!mountedBook) return;
  const { start, end } = mangaWindow.value;
  const center = Math.floor((start + end - 1) / 2);
  releaseDistantPageUrls(mountedBook, center, end - 1 - center);
}

function syncMountedMangaImages() {
  const root = scrollRoot.value;
  if (!root || disposed || !isManga.value) return;
  const { start, end } = mangaWindow.value;
  for (const [index, image] of mangaImages) {
    if (index >= start && index < end && root.contains(image)) continue;
    image.removeAttribute('src');
    image.removeAttribute('data-current-src');
    clearOriginalImageSource(image);
    mangaImages.delete(index);
    mangaLoadedIndexes.delete(index);
    mangaDecodeQueue.delete(index);
    mangaDecoding.delete(index);
  }
  for (const image of root.querySelectorAll<HTMLImageElement>('img[data-lazy-index]')) {
    mangaImages.set(Number(image.dataset.lazyIndex), image);
  }
  if (props.opening) pollOpeningMangaFrame();
  else {
    releaseFarWebtoonPages();
    syncMangaScrollPosition();
  }
}

watch(mangaWindow, syncMountedMangaImages, { flush: 'post' });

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
  if (mangaLoadedIndexes.has(index)) return;
  mangaLoadedIndexes.add(index);
  const page = reader.activePages[index];
  if ((!page.imageWidth || !page.imageHeight) && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
    page.imageWidth = (page.itemRef as MangaPageItem | undefined)?.imageWidth || imgEl.naturalWidth;
    page.imageHeight = (page.itemRef as MangaPageItem | undefined)?.imageHeight || imgEl.naturalHeight;
    const item = page.itemRef as MangaPageItem | undefined;
    if (item) {
      item.imageWidth = page.imageWidth;
      item.imageHeight = page.imageHeight;
    }
    const root = scrollRoot.value;
    const heights = mangaHeights.value;
    if (root) {
      const top = mangaTop(root);
      const atEnd = top > 2 && top >= mangaMaxTop(root) - 2;
      const line = root.clientHeight * 0.45;
      const anchor = findMangaPageIndex(top + line);
      const offset = top + line - MANGA_ROOT_PADDING - heights.offset(anchor);
      const nextHeight = mangaPageHeight(page) + MANGA_PAGE_GAP;
      if (heights.height(index) !== nextHeight) {
        heights.set(index, nextHeight);
        mangaHeightRevision.value++;
        const corrected = MANGA_ROOT_PADDING + heights.offset(anchor) + Math.min(offset, heights.height(anchor) - 1) - line;
        if (mangaJumpAnchor) {
          const index = mangaJumpAnchor.index;
          setMangaTop(root, mangaPageTarget(root, index), index);
        } else if (atEnd) setMangaTop(root, mangaMaxTop(root));
        else if (top > 2 && Math.abs(corrected - top) >= 1) setMangaTop(root, corrected);
        else updateMangaWindow(top);
      }
    }
  }
  if (IMAGE_ENHANCE_ENABLED && reader.layoutConfig.imageEnhance !== 'off') {
    syncWebtoonImageEnhancement(index, imgEl, props.opening ? 'low' : 'high');
  }
  if (index === reader.activePages.length - 1) syncScrollBounds();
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
  const openingImage = mangaImages.get(initialMangaIndex);
  if (openingImage && !mangaLoadedIndexes.has(initialMangaIndex) && hasUsablePixels(openingImage)) {
    markMangaImageLoaded(initialMangaIndex, openingImage);
  }
  if (!mangaLoadedIndexes.has(initialMangaIndex)) {
    if (!mangaDecoding.has(initialMangaIndex) && !mangaDecodeQueue.has(initialMangaIndex)) {
      enqueueMangaDecode(initialMangaIndex, { force: true });
    }
    return;
  }
  if (!scrollRoot.value || scrollRoot.value.clientHeight <= 0) return;
  const { start, end } = getMangaVisibleRange();
  for (let index = start; index <= end; index++) {
    if (failedOpeningImages.has(index)) {
      reportFirstFrame(false);
      return;
    }
    const image = mangaImages.get(index);
    if (image && hasUsablePixels(image)) markMangaImageLoaded(index, image);
  }
  if (pendingMangaTop !== null) return;
  const visible = getMangaVisibleRange();
  let waiting = false;
  for (let index = visible.start; index <= visible.end; index++) {
    if (mangaLoadedIndexes.has(index)) continue;
    enqueueMangaDecode(index, { force: true });
    waiting = true;
  }
  if (!waiting) reportFirstFrame(true, initialMangaIndex === 0 ? mangaImages.get(0) : null);
}

function enqueueMangaDecode(index: number, options: { force?: boolean } = {}) {
  if (disposed || !isManga.value) return;
  const imgEl = mangaImages.get(index);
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
  const { start, end } = mangaWindow.value;
  for (const [index, task] of mangaDecodeQueue) {
    if (index < start || index >= end) {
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
      requireDecode: props.opening,
      priority: best.force || (best.index >= visible.start && best.index <= visible.end) ? 'high' : 'low'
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
        if (!props.opening) releaseFarWebtoonPages();
        else pollOpeningMangaFrame();
        pumpMangaDecodeQueue();
      });
  }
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
  if (!mangaViewportHeight || pendingMangaTop !== null || props.opening) return;
  const top = mangaTop(root);
  if (mangaJumpAnchor && Math.abs(top - mangaJumpAnchor.top) > 1) mangaJumpAnchor = null;
  if (updateMangaOrigin(top)) {
    setMangaTop(root, top);
    return;
  }
  updateMangaWindow(top);
  const nextIndex = mangaJumpAnchor?.index ?? webtoonIndexAtTop(root, top);
  if (nextIndex !== reader.currentIndex) {
    const previousIndex = reader.currentIndex;
    reader.currentIndex = nextIndex;
    scheduleReadingOperationLog(previousIndex);
    reader.pageIndicator = `${nextIndex + 1} / ${reader.activePages.length}`;
    reader.sliderValue = nextIndex;
    reader.touchProgress();
  }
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
  const maxTop = isManga.value ? mangaMaxTop(root) : Math.max(0, root.scrollHeight - root.clientHeight);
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
  clearTtsHoverPreview();
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    const root = scrollRoot.value;
    if (root) {
      const now = performance.now();
      const top = isManga.value ? mangaTop(root) : root.scrollTop;
      const elapsed = now - lastScrollAt;
      if (elapsed > 0) mangaScrollVelocity = (top - lastScrollTop) / elapsed * 1000;
      lastScrollTop = top;
      lastScrollAt = now;
    }
    syncScrollBounds();
    if (isManga.value) syncMangaScrollPosition();
    else {
      syncNovelScrollPosition();
      checkTtsFollowPausedByUserScroll();
    }
  });
}

function syncWebtoonScrollRatio() {
  const root = scrollRoot.value;
  if (!root || disposed || reader.currentBook?.id !== mountedBookId) return;
  const maxTop = isManga.value ? mangaMaxTop(root) : Math.max(0, root.scrollHeight - root.clientHeight);
  const top = isManga.value ? mangaTop(root) : root.scrollTop;
  reader.webtoonScrollRatio = maxTop > 0 ? Math.min(1, Math.max(0, top / maxTop)) : 0;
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
  const top = isManga.value ? mangaTop(root) : root.scrollTop;
  const maxTop = isManga.value ? mangaMaxTop(root) : Math.max(0, root.scrollHeight - root.clientHeight);
  const atStart = top <= 2;
  const atEnd = top >= maxTop - 2
    && (!isManga.value || hasUsablePixels(mangaImages.get(reader.activePages.length - 1)));
  const previous = reader.webtoonBounds;
  if (previous.atStart === atStart && previous.atEnd === atEnd) return;
  reader.webtoonBounds = { atStart, atEnd };
}

function onContentLoad() {
  syncScrollBounds();
  if (!isManga.value) {
    scheduleNovelOffsetMeasure();
    scheduleTtsActiveHighlightSync(true);
  }
}

function scrollToSection(index: number, behavior: ScrollBehavior = 'auto') {
  const root = scrollRoot.value;
  if (!root) return;
  const normalizedBehavior: ScrollBehavior = behavior === 'smooth' ? 'smooth' : 'auto';
  cancelQueuedWebtoonScroll();
  if (isManga.value) {
    const target = mangaPageTarget(root, index);
    if (normalizedBehavior === 'smooth' && mangaImages.has(index) && Math.abs(mangaTop(root) - target) <= root.clientHeight * 2
      && target >= mangaOrigin.value && webtoonIndexAtTop(root, Math.min(mangaMaxTop(root), target)) === index) {
      mangaJumpAnchor = null;
      root.scrollTo({ top: target - mangaOrigin.value, behavior: 'smooth' });
    } else setMangaTop(root, target, index);
    return;
  }
  ensureNovelOffsets();
  if (Number.isFinite(novelOffsets[index])) {
    // scrollTo 不走 scroll-padding，手动减去顶部工具栏预留高度。
    const paddingTop = parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
    const top = Math.max(0, novelOffsets[index] - paddingTop);
    programmaticScrollUntil = performance.now() + 900;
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
  const origin = isManga.value ? mangaOrigin.value : 0;
  const limit = Math.max(0, root.scrollHeight - root.clientHeight);
  if (isManga.value && (target < origin || target > origin + limit)) setMangaTop(root, target);
  else root.scrollTo({ top: Math.min(limit, target - origin), behavior: 'smooth' });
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
  const maxTop = isManga.value ? mangaMaxTop(root) : Math.max(0, root.scrollHeight - root.clientHeight);
  const base = webtoonScrollTarget ?? (isManga.value ? mangaTop(root) : root.scrollTop);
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
  scrollRoot.value!.addEventListener('wheel', onUserScrollIntent, { passive: true });
  scrollRoot.value!.addEventListener('touchmove', onUserScrollIntent, { passive: true });
  scrollRoot.value!.addEventListener('pointerdown', onUserScrollIntent, { passive: true });
  scrollRoot.value!.addEventListener('load', onContentLoad, true);
  boundsObserver = new ResizeObserver(() => {
    syncScrollBounds();
    if (isManga.value) {
      if (mangaResizeFrame) return;
      mangaResizeFrame = requestAnimationFrame(() => {
        mangaResizeFrame = 0;
        rebuildMangaHeights();
      });
    } else scheduleNovelOffsetMeasure();
  });
  boundsObserver.observe(scrollRoot.value!);
  if (!isManga.value && novelContent.value) {
    novelContentObserver = new ResizeObserver(() => {
      syncScrollBounds();
      scheduleNovelOffsetMeasure();
      scheduleTtsActiveHighlightSync(true);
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
    const maxTop = isManga.value ? mangaMaxTop(root) : Math.max(0, root.scrollHeight - root.clientHeight);
    const top = clamped * maxTop;
    if (isManga.value) {
      setMangaTop(root, top);
      return;
    }
    if (typeof root.scrollTo === 'function') root.scrollTo({ top, behavior: 'auto' });
    else root.scrollTop = top;
    syncScrollBounds();
    syncNovelScrollPosition();
  };
  reader.webtoonIndexAtRatio = (ratio: number) => {
    const root = scrollRoot.value;
    if (!root || disposed || reader.currentBook?.id !== mountedBookId) return reader.currentIndex;
    const maxTop = isManga.value ? mangaMaxTop(root) : Math.max(0, root.scrollHeight - root.clientHeight);
    if (isManga.value && !mangaHeights.value.count) {
      return Math.round(ratio * Math.max(0, reader.activePages.length - 1));
    }
    return webtoonIndexAtTop(root, ratio * maxTop);
  };

  if (isManga.value) {
    rebuildMangaHeights();
    scheduleOpeningRecheck();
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
    reader.layoutConfig.pageMargin,
    theme.readerSurfaceMode,
    theme.surfaceMode,
    theme.effectiveSurfaceMode,
    theme.themeColor
  ],
  () => {
    syncEpubUserOptions();
    if (!isManga.value) scheduleTtsActiveHighlightSync(true);
  },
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
  [() => reader.layoutConfig.webtoonFit, () => reader.activePages],
  rebuildMangaHeights,
  { flush: 'post' }
);

watch(
  () => reader.layoutConfig.imageEnhance,
  () => {
    if (!IMAGE_ENHANCE_ENABLED || !isManga.value || disposed) return;
    enhanceGeneration++;
    const visible = getMangaVisibleRange();
    for (const index of mangaLoadedIndexes) {
      const priority: TaskPriority = index >= visible.start && index <= visible.end ? 'high' : 'low';
      syncWebtoonImageEnhancement(index, mangaImages.get(index), priority);
    }
  }
);

watch(() => props.opening, opening => {
  if (!opening) {
    if (isManga.value) syncMangaScrollPosition();
    reader.touchProgress();
  }
});

watch(
  () => [tts.isActive, tts.bookId, tts.chapterIndex, tts.currentText, tts.settings.preferRubyText, tts.followPaused, ui.readerDrawerOpen, ui.imagePreview],
  () => {
    clearTtsHoverPreview();
    if (isManga.value) return;
    void nextTick(() => {
      syncPlainNovelTtsHighlight();
      if (tts.isActive && tts.bookId === mountedBookId && !tts.followPaused && activeHighlightEl) {
        scrollHighlightElementIntoView(activeHighlightEl);
      }
    });
  },
  { immediate: true, flush: 'post' }
);

onBeforeUnmount(() => {
  clearTtsHoverPreview();
  clearTtsActiveHighlight(true);
  disposed = true;
  enhanceGeneration++;
  if (readingOperationTimer) window.clearTimeout(readingOperationTimer);
  boundsObserver?.disconnect();
  novelContentObserver?.disconnect();
  if (scrollRoot.value) {
    scrollRoot.value.removeEventListener('scroll', onScroll);
    scrollRoot.value.removeEventListener('wheel', onUserScrollIntent);
    scrollRoot.value.removeEventListener('touchmove', onUserScrollIntent);
    scrollRoot.value.removeEventListener('pointerdown', onUserScrollIntent);
    scrollRoot.value.removeEventListener('load', onContentLoad, true);
  }
  if (scrollFrame) cancelAnimationFrame(scrollFrame);
  scrollFrame = 0;
  cancelQueuedWebtoonScroll();
  if (novelOffsetFrame) cancelAnimationFrame(novelOffsetFrame);
  novelOffsetFrame = 0;
  if (mangaResizeFrame) cancelAnimationFrame(mangaResizeFrame);
  mangaImages.clear();
  mangaDecodeQueue.clear();
  mangaDecoding.clear();
  mangaLoadedIndexes.clear();
  stopOpeningRecheck();
  reader.webtoonScrollBy = null;
  reader.webtoonScrollTo = null;
  reader.webtoonScrollToRatio = null;
  reader.webtoonIndexAtRatio = null;
  reader.webtoonScrollRatio = null;
  reader.webtoonSectionRatios = [];
});
</script>
