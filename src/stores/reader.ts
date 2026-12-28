/* ============================================================================
   HOMURA · 阅读器 Store
   ----------------------------------------------------------------------------
   当前书籍 / 页码 / 双缓冲槽位 / 排版配置，以及全部翻页与排版动作。
   注意：含 DOM 引用、Animation、timer、zipContent 的字段一律 shallowRef，
   避免 Vue 深度代理拖慢动画帧、避免 Animation 对象被代理后 cancel 异常。
   渲染本体在 PaginatedView.vue / WebtoonView.vue 内直操作 ref DOM，
   二者挂载时把渲染 / 滚动函数注册到本 store（renderFn / webtoonScrollBy /
   webtoonScrollTo），store 动作只负责状态流转后触发对应函数。
   ========================================================================== */

import { t } from '../composables/useI18n.ts';
import { defineStore } from 'pinia';
import { ref, shallowRef, reactive, computed, nextTick, onScopeDispose, watch } from 'vue';
import { useShelfStore } from './shelf.ts';
import { DEFAULT_READER_SETTINGS, useSettingsStore } from './settings.ts';
import { useStatsStore } from './stats.ts';
import { TRANSITION_OPTIONS, useThemeStore } from './theme.ts';
import { useUiStore } from './ui.ts';
import { readStoredBook } from '../services/bookSourceOpen.ts';
import { createReadingSession, releaseReadingResources, type ReadingSession } from '../services/readingSession.ts';
import { buildActivePages, buildActivePageSteps, finishPagination, createNovelPaginator, ensureChapterImagesResolved, ensurePageUrlLoaded, getNovelPaginationKey, type MangaPageItem } from '../services/pagination.ts';
import type { NovelPaginatorBase } from '../services/pagination.ts';
import { readPdfOutline } from '../services/pdfOutline.ts';
import type { PdfDocLike } from '../services/pdf.ts';
import { HomuraStore } from '../services/storage.ts';
import { hydrateChmChapterWindow } from '../services/chmParser.ts';
import {
  isValidFontValue,
  isValidLatinFontValue,
  READER_LINE_HEIGHT_OPTIONS,
  READER_MARGIN_OPTIONS,
  resolveFontValue,
  resolveLatinFontValue,
  resolveReaderMetrics
} from '../services/readerLayout.ts';
import { applyRestoredProgress, scheduleProgressSave, flushProgress, restoreSourceChapterPosition } from '../services/progress.ts';
import { resolveEpubLink, findEpubLinkPage } from '../services/epubLinks.ts';
import {
  extractFootnoteContent,
  formatFootnoteLabel,
  getLinkAnchorRect,
  isLikelyFootnoteLink,
  protectInlineFootnoteMarkersHtml,
  type FootnoteAnchorRect
} from '../services/epubFootnotes.ts';
import { openReadingUrl } from '../services/external.ts';
import { logRuntimeOperation } from '../services/runtimeLogs.ts';
import { toast } from '../services/toast.ts';
import { collectionReadingOrder, spreadBounds } from '../services/collectionReading.ts';
import { defaultReadingDirectionForBook } from '../services/shelfSections.ts';
import { pageTurnTarget } from '../services/pageTurnGeometry.ts';
import { scheduleSmartStorage } from '../services/smartStorageRuntime.ts';
import { readSmartStorageConfig } from '../services/smartStorageSettings.ts';
import { computeIdleCappedElapsed, READING_IDLE_TIMEOUT_MS } from '../services/readingStatsAnalytics.ts';
import { SMART_STORAGE_DEFAULTS } from '../services/smartStorage.ts';
import { canStoreManagedNovel } from '../services/managedBook.ts';
import { hasEpubShadowContent } from '../services/epubColumns.ts';
import { IMAGE_ENHANCE_ENABLED, isValidImageEnhanceMode, type ImageEnhanceMode } from '../services/anime4kShaders.ts';
import { clearImageEnhanceCache } from '../services/imageUpscaler.ts';
import {
  listBookBookmarks,
  saveBookBookmarks,
  extractBookmarkExcerpt,
  resolveBookmarkPageIndex,
  findMatchingBookmarksForRange,
  type BookBookmark
} from '../services/bookmarks.ts';
import type { Book, PdfOutlineEntry, ReaderPage } from '../types.ts';

/** 长篇小说增量分页任务对象（内部仅 reader store 使用） */
interface NovelPaginationJob {
  bookId: string;
  paginator: NovelPaginatorBase;
  order: number[];
  cursor: number;
  chapterSteps: ReturnType<NovelPaginatorBase['paginateChapterSteps']> | null;
  pendingChapters: Set<number>;
  pendingSince: number | null;
  idleTimedOut: boolean;
  idle: number | null;
  timer: number | null;
  releaseMeasurer?: () => void;
}

/** 排版配置（local，比 ReaderLayoutConfig 更贴合运行时的字符串档位） */
interface ReaderLayout {
  direction: string;
  pagedDirection: string;
  verticalText: boolean;
  followBookLayout: boolean;
  spread: number;
  coverOffset: boolean;
  fontSize: number;
  webtoonFit: string;
  fontFamily: string;
  latinFontFamily: string;
  lineHeight: number | string;
  pageMargin: number | string;
  imageEnhance: ImageEnhanceMode;
  rtlInvertButtons?: boolean;
  [key: string]: unknown;
}

const LAYOUT_DIRECTIONS = ['ltr', 'rtl', 'vertical'];
const WEBTOON_FITS = ['screen', 'medium', 'wide'];
const LINE_HEIGHTS = READER_LINE_HEIGHT_OPTIONS.map(option => option.value);
const PAGE_MARGINS = READER_MARGIN_OPTIONS.map(option => option.value);
export const WEBTOON_FIT_LABELS = { screen: '完整单张', medium: '适中宽幅', wide: '超宽满屏' };
export const NOVEL_FONT_MIN = 14;
export const NOVEL_FONT_MAX = 28;
export const NOVEL_FONT_STEP = 2;

// 字号只提供 14–28px 的偶数档；旧记录里的奇数先归一到最近偶数。
function clampNovelFontSize(value: number) {
  return Math.min(NOVEL_FONT_MAX, Math.max(NOVEL_FONT_MIN, Math.round(value / NOVEL_FONT_STEP) * NOVEL_FONT_STEP));
}

const NOVEL_INCREMENTAL_MIN_CHAPTERS = 6;
const NOVEL_INCREMENTAL_MIN_CHARS = 60000;
const NOVEL_PAGINATION_SLICE_MS = 6;
const OPENING_PAGINATION_SLICE_MS = 4;
const NOVEL_PAGINATION_BATCH_SIZE = 4;
const NOVEL_PAGINATION_BATCH_WAIT_MS = 120;
const RETURN_LOCATION_BUTTON_DURATION_MS = 5_000;

export const useReaderStore = defineStore('reader', () => {
  const settings = useSettingsStore();
  const theme = useThemeStore();
  const ui = useUiStore();
  const currentBook = shallowRef<Book | null>(null);
  const shelf = useShelfStore();
  const openingBook = ref(false);
  const openError = ref('');
  const readingCollectionId = ref<string | null>(null);
  const collectionOrderIds = shallowRef<string[]>([]);
  const webtoonBounds = shallowRef({ atStart: true, atEnd: false });
  const webtoonScrollRatio = ref<number | null>(null);
  const webtoonSectionRatios = shallowRef<number[]>([]);
  let activeSession: ReadingSession | null = null;
  let openingSession: ReadingSession | null = null;
  const closingSessions = new Map<string, Promise<void>>();
  const retiredSessions = new WeakSet<ReadingSession>();
  onScopeDispose(() => {
    if (activeSession || openingSession) closeReader();
    clearReadingClock();
  });
  let deferOpeningPagination = false;
  const currentIndex = ref(0);
  interface ReadingClockState {
    bookId: string;
    since: number | null;
    lastActivityAt: number;
    idleTimer: ReturnType<typeof setTimeout> | null;
    goalTimer: ReturnType<typeof setTimeout> | null;
    pausedByIdle: boolean;
    lastPageIndex: number | null;
    pendingPages: number;
  }
  let readingClock: ReadingClockState | null = null;

  function msUntilNextLocalMidnight(nowMs = Date.now()): number {
    const now = new Date(nowMs);
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0).getTime();
    return Math.max(1000, nextMidnight - nowMs);
  }

  function clearReadingClock() {
    if (readingClock?.idleTimer) clearTimeout(readingClock.idleTimer);
    if (readingClock?.goalTimer) clearTimeout(readingClock.goalTimer);
    readingClock = null;
  }

  function armDailyGoalTimer(minDelayMs = 80) {
    if (!readingClock) return;
    if (readingClock.goalTimer) {
      clearTimeout(readingClock.goalTimer);
      readingClock.goalTimer = null;
    }
    if (document.hidden || readingClock.since === null || readingClock.pausedByIdle) return;

    const targetBookId = readingClock.bookId;
    const statsStore = useStatsStore();
    if (!statsStore.loaded) {
      void statsStore.load().then(() => {
        if (readingClock?.bookId === targetBookId && statsStore.loaded) {
          armDailyGoalTimer(minDelayMs);
        }
      }).catch(() => {});
      return;
    }

    const midnightWaitMs = msUntilNextLocalMidnight();
    if (statsStore.isTodayCheckedIn()) {
      readingClock.goalTimer = setTimeout(() => {
        if (!readingClock || readingClock.bookId !== targetBookId) return;
        readingClock.goalTimer = null;
        armDailyGoalTimer();
      }, midnightWaitMs);
      return;
    }

    const nowPerf = performance.now();
    const currentUnflushedMs = computeIdleCappedElapsed(
      readingClock.since,
      nowPerf,
      readingClock.lastActivityAt,
      READING_IDLE_TIMEOUT_MS
    );
    const alreadyTodayMs = statsStore.todayLoggedDurationMs();
    const remainingMs = Math.max(0, statsStore.dailyGoalMs - (alreadyTodayMs + currentUnflushedMs));
    const waitMs = Math.min(Math.max(minDelayMs, remainingMs + 60), midnightWaitMs);

    readingClock.goalTimer = setTimeout(() => {
      if (!readingClock || readingClock.bookId !== targetBookId) return;
      readingClock.goalTimer = null;
      if (document.hidden || readingClock.since === null || readingClock.pausedByIdle) return;
      const shelf = useShelfStore();
      void flushProgress(progressSnapshot(), shelf).finally(() => {
        if (readingClock?.bookId === targetBookId) {
          armDailyGoalTimer(1000);
        }
      });
    }, waitMs);
  }

  function armIdleTimer() {
    if (!readingClock) return;
    if (readingClock.idleTimer) clearTimeout(readingClock.idleTimer);
    readingClock.idleTimer = null;
    if (document.hidden || readingClock.since === null) return;
    const targetBookId = readingClock.bookId;
    readingClock.idleTimer = setTimeout(() => {
      if (!readingClock || readingClock.bookId !== targetBookId) return;
      readingClock.idleTimer = null;
      if (readingClock.goalTimer) {
        clearTimeout(readingClock.goalTimer);
        readingClock.goalTimer = null;
      }
      if (readingClock.since !== null) {
        const snapshot = progressSnapshot();
        const shelf = useShelfStore();
        void flushProgress(snapshot, shelf);
        if (readingClock && readingClock.bookId === targetBookId) {
          readingClock.since = null;
          readingClock.pausedByIdle = true;
        }
      }
    }, READING_IDLE_TIMEOUT_MS);
  }

  function startReadingTime(book: Book) {
    if (book !== currentBook.value || readingClock?.bookId === book.id) return;
    clearReadingClock();
    const now = performance.now();
    readingClock = {
      bookId: book.id,
      since: document.hidden ? null : now,
      lastActivityAt: now,
      idleTimer: null,
      goalTimer: null,
      pausedByIdle: false,
      lastPageIndex: currentIndex.value,
      pendingPages: 0
    };
    armIdleTimer();
    armDailyGoalTimer();
  }

  function noteReadingActivity() {
    if (!readingClock || document.hidden) return;
    const now = performance.now();
    const wasIdle = readingClock.pausedByIdle && readingClock.since === null;
    const shouldRearm = wasIdle || (now - readingClock.lastActivityAt >= 10_000);
    readingClock.lastActivityAt = now;
    if (wasIdle) {
      readingClock.since = now;
      readingClock.pausedByIdle = false;
      armDailyGoalTimer();
    }
    if (shouldRearm) armIdleTimer();
  }

  function resumeReadingTime() {
    if (!readingClock || document.hidden) return;
    const now = performance.now();
    readingClock.lastActivityAt = now;
    readingClock.pausedByIdle = false;
    if (readingClock.since === null) readingClock.since = now;
    armIdleTimer();
    armDailyGoalTimer();
  }

  function takeReadingTime(bookId: string) {
    if (!readingClock || readingClock.bookId !== bookId || readingClock.since === null) return 0;
    const now = performance.now();
    const elapsed = computeIdleCappedElapsed(
      readingClock.since,
      now,
      readingClock.lastActivityAt,
      READING_IDLE_TIMEOUT_MS
    );
    readingClock.since = document.hidden || readingClock.pausedByIdle ? null : now;
    if (readingClock.since !== null && !readingClock.pausedByIdle) {
      armDailyGoalTimer();
    }
    return elapsed;
  }

  watch(() => useStatsStore().dailyGoalMinutes, () => {
    armDailyGoalTimer();
  });

  function takeReadingPages(bookId: string) {
    if (!readingClock || readingClock.bookId !== bookId) return 0;
    const pages = readingClock.pendingPages;
    readingClock.pendingPages = 0;
    return pages;
  }

  let smartReading: {
    book: Book;
    session: ReadingSession;
    openedAt: number;
    activeSince: number | null;
    activeMs: number;
    startIndex: number;
    progressed: boolean;
    coldOpenMs?: number;
    cachedOpenMs?: number;
    sampleSent: boolean;
    readingSent: boolean;
  } | null = null;
  let smartReadingTimer: number | undefined;

  function updateSmartReadingTime() {
    if (!smartReading) return;
    const now = Date.now();
    if (smartReading.activeSince !== null) smartReading.activeMs += now - smartReading.activeSince;
    smartReading.activeSince = document.hidden ? null : now;
  }

  function reportSmartReading() {
    if (!smartReading) return;
    const { book, session, openedAt, activeMs, progressed, coldOpenMs, cachedOpenMs, sampleSent, readingSent } = smartReading;
    const qualifies = progressed || activeMs >= SMART_STORAGE_DEFAULTS.minReadingSessionMs;
    if ((sampleSent || (coldOpenMs === undefined && cachedOpenMs === undefined)) && (readingSent || !qualifies)) return;
    smartReading.sampleSent = true;
    smartReading.readingSent ||= qualifies;
    session.retainUntil(scheduleSmartStorage(book, {
      bookId: book.id,
      openedAt,
      closedAt: Date.now(),
      activeMs,
      progressed,
      coldOpenMs: sampleSent ? undefined : coldOpenMs,
      cachedOpenMs: sampleSent ? undefined : cachedOpenMs
    }));
  }

  function updateSmartReadingVisibility() {
    if (!smartReading) return;
    updateSmartReadingTime();
    window.clearTimeout(smartReadingTimer);
    reportSmartReading();
    if (!document.hidden && !smartReading.readingSent) {
      const remaining = Math.max(0, SMART_STORAGE_DEFAULTS.minReadingSessionMs - smartReading.activeMs);
      smartReadingTimer = window.setTimeout(updateSmartReadingVisibility, remaining);
    }
  }

  function finishSmartReading() {
    if (!smartReading) return;
    updateSmartReadingTime();
    reportSmartReading();
    window.clearTimeout(smartReadingTimer);
    document.removeEventListener('visibilitychange', updateSmartReadingVisibility);
    smartReading = null;
  }
  // 「回到上次位置」：目录跳读前记下起点（锚点 + 页码），左下角出现 ↺ 页码 圆钮，
  // 点击回到跳读前的那一屏。锚点让字号 / 窗口重排后也能落回原章节位置。
  const previousLocation = shallowRef<{
    index: number;
    anchor: { chapterIndex: number; ratio: number } | null;
    pageNumber: number;
    expiresAt: number;
  } | null>(null);
  const currentBookmarks = shallowRef<BookBookmark[]>([]);
  const activePages = shallowRef<ReaderPage[]>([]);
  const preservedSpread = shallowRef<{ index: number; start: number } | null>(null);
  const renderToken = ref(0);
  const lastWheelTurnTime = ref(0);

  // Double-Buffer State for 60fps / 120fps Hardware-Accelerated Page Turning
  const currentStageModeKey = ref('');
  const activeBufferSlot = ref(0); // 0 = Buffer A, 1 = Buffer B
  const activeTransitionAnims = shallowRef<Animation[]>([]);
  const preloadTimer = ref<number | null>(null);
  const resizeTimer = ref<number | null>(null);
  let fontPaginationTimer = 0;
  // 长篇小说在后台按章节增量补页；补页期间不把当前页判定成全书末页。
  const paginationPending = ref(false);
  // 区分用户主动翻页与后台增量补页导致的页码重映射，避免底栏反复闪出临时总页数。
  const silentRemapCount = ref(0);
  let novelPaginationJob: NovelPaginationJob | null = null;
  // 已测出的分页尺寸；阅读器刚挂载时的 ResizeObserver 不应重复跑同一套分页。
  let activeNovelPaginationKey = '';
  // App.vue 的 #novelPaginationMeasurer 隐藏 div，供智能分页实测 scrollHeight
  const measurerEl = shallowRef<HTMLElement | null>(null);
  // PDF 书签目录延后在首帧后或打开目录抽屉时懒解析；用独立修订号触发目录重绘，避免触发 currentBook watcher
  const pdfOutlineRevision = ref(0);
  const pdfOutlineTasks = new WeakMap<Book, Promise<PdfOutlineEntry[]>>();
  let pdfOutlineTimer: number | null = null;
  let pdfOutlineIdle: number | null = null;

  function cancelPdfOutlineSchedule() {
    if (pdfOutlineIdle !== null && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(pdfOutlineIdle);
      pdfOutlineIdle = null;
    }
    if (pdfOutlineTimer !== null) {
      window.clearTimeout(pdfOutlineTimer);
      pdfOutlineTimer = null;
    }
  }

  async function ensurePdfOutlineLoaded(): Promise<PdfOutlineEntry[]> {
    const book = currentBook.value;
    const session = activeSession;
    if (!book || book.format !== 'pdf' || (!book.pdfDoc && !book.loadOutline) || Array.isArray(book.outline)) {
      return book?.outline || [];
    }
    let task = pdfOutlineTasks.get(book);
    if (!task) {
      const signal = session?.signal;
      const outlinePromise = book.loadOutline
        ? book.loadOutline(signal)
        : readPdfOutline(book.pdfDoc as PdfDocLike, { signal }).then(entries => {
          if (!signal?.aborted && !book.remote) {
            void HomuraStore.updateSourcePdfOutline(book.id, entries).catch(() => {});
          }
          return entries;
        });
      task = outlinePromise
        .catch(() => [] as PdfOutlineEntry[])
        .then(entries => {
          if (signal?.aborted) return [];
          book.outline = entries;
          if (currentBook.value === book && activeSession === session) {
            pdfOutlineRevision.value++;
          }
          return entries;
        });
      pdfOutlineTasks.set(book, task);
    }
    return task;
  }

  function schedulePdfOutlineLoad() {
    cancelPdfOutlineSchedule();
    const book = currentBook.value;
    if (!book || book.format !== 'pdf' || (!book.pdfDoc && !book.loadOutline) || Array.isArray(book.outline)) return;
    const isNativeLazy = Boolean(book.loadOutline && !book.pdfDoc);
    if (typeof requestIdleCallback === 'function') {
      pdfOutlineIdle = requestIdleCallback(() => {
        pdfOutlineIdle = null;
        void ensurePdfOutlineLoaded();
      }, { timeout: isNativeLazy ? 2000 : 1200 });
    } else {
      pdfOutlineTimer = window.setTimeout(() => {
        pdfOutlineTimer = null;
        void ensurePdfOutlineLoaded();
      }, isNativeLazy ? 1200 : 250);
    }
  }

  // 组件挂载时注册的渲染 / 滚动入口（PaginatedView / WebtoonView）
  const renderFn = shallowRef<((transitionDir: string) => void) | null>(null);
  const remapRenderedSpread = shallowRef<((index: number, pages: ReaderPage[], total: number) => void) | null>(null);
  const isPageTurnBusy = shallowRef<(() => boolean) | null>(null);
  const progressPointerActive = ref(false);
  const webtoonScrollBy = shallowRef<((direction: number) => void) | null>(null);
  const webtoonScrollTo = shallowRef<((index: number, fragment?: string) => void) | null>(null);
  const webtoonScrollToRatio = shallowRef<((ratio: number) => void) | null>(null);
  const webtoonIndexAtRatio = shallowRef<((ratio: number) => number) | null>(null);

  // 底栏页码与滑条位置由渲染函数回写，BottomBar 响应式读取
  const pageIndicator = ref('1 / 1');
  const sliderValue = ref(0);
  // 窄屏（<768）强制按单页渲染：双页并排在小屏上不可读
  const effectiveDouble = ref(false);

  const DOUBLE_SPREAD_MIN_WIDTH = 768;

  // 排版配置（纯数据，可安全响应式）
  const layoutConfig = reactive({
    ...settings.readerDefaults,
    rtlInvertButtons: true     // 日漫右→左模式下默认「左边是下一页」
  });
  const transitionStyle = computed(() => layoutConfig.direction === 'vertical' ? 'scroll' : theme.transitionStyle);

  const currentCollection = computed(() => currentBook.value ? shelf.collections.find(item => item.bookIds.includes(currentBook.value?.id ?? '')) || null : null);
  const collectionBooks = computed(() => {
    const collection = currentCollection.value;
    if (!collection) return [];
    const books = shelf.booksInCollection(collection.id);
    return collectionReadingOrder(books, (readingCollectionId.value === collection.id ? collectionOrderIds.value : []) as never[]);
  });
  function preservedBounds(index: number) {
    const spread = preservedSpread.value;
    if (!effectiveDouble.value || spread?.index !== index) return null;
    return { start: spread.start, end: spread.start + 1 };
  }

  const pagedBounds = computed(() => preservedBounds(currentIndex.value)
    ?? spreadBounds(currentIndex.value, activePages.value.length, effectiveDouble.value, layoutConfig.coverOffset));

  function isAtPagedBoundary(forward: boolean) {
    return forward
      ? activePages.value.length > 0 && pagedBounds.value.end === activePages.value.length - 1
      : pagedBounds.value.start === 0;
  }

  const atFirstPage = computed(() => layoutConfig.direction === 'vertical' ? webtoonBounds.value.atStart : isAtPagedBoundary(false));
  const atLastPage = computed(() => {
    if (paginationPending.value) return false;
    return layoutConfig.direction === 'vertical'
      ? webtoonBounds.value.atEnd
      : isAtPagedBoundary(true);
  });

  // 跳读后才有返回目标；已经回到原来的那一屏（单双页同屏）时按钮自动消失
  const canReturnToPreviousLocation = computed(() => {
    const target = previousLocation.value;
    if (!target || !currentBook.value || layoutConfig.direction === 'vertical') return false;
    const total = activePages.value.length;
    if (!total) return false;
    const from = spreadBounds(target.index, total, effectiveDouble.value, layoutConfig.coverOffset).start;
    const now = pagedBounds.value.start;
    return from !== now;
  });

  const isCurrentBookmarked = computed(() => {
    if (!currentBook.value || !activePages.value.length) return false;
    const isVertical = layoutConfig.direction === 'vertical';
    const start = isVertical ? currentIndex.value : pagedBounds.value.start;
    const end = isVertical ? currentIndex.value : pagedBounds.value.end;
    return findMatchingBookmarksForRange(currentBookmarks.value, activePages.value, start, end).length > 0;
  });

  // ---- 纯派生逻辑（原 reader.js 的查询函数） ----

  function isDoubleSpreadFor(book: Book | null, layout: ReaderLayout) {
    if (layout.spread !== 2) return false;
    if (typeof window === 'undefined') return true;
    if (book?.type === 'manga') return window.innerWidth >= DOUBLE_SPREAD_MIN_WIDTH;
    const stage = document.querySelector<HTMLElement>('[data-reader-stage]');
    return resolveReaderMetrics({
      width: stage?.clientWidth || window.innerWidth,
      height: stage?.clientHeight || window.innerHeight,
      layout: { ...layout, pageMargin: typeof layout.pageMargin === 'string' ? layout.pageMargin : undefined },
      compact: window.innerWidth < 900
    }).isDouble;
  }

  function canUseDoubleSpread() {
    return isDoubleSpreadFor(currentBook.value, layoutConfig);
  }

  // 同步「当前实际是否双页」，供顶栏状态与窗口尺寸变化判断复用
  function syncEffectiveSpread() {
    effectiveDouble.value = canUseDoubleSpread();
    return effectiveDouble.value;
  }

  function getSpreadPair(index: number) {
    const double = syncEffectiveSpread();
    const bounds = preservedBounds(index) ?? spreadBounds(index, activePages.value.length, double, layoutConfig.coverOffset);
    return activePages.value.slice(bounds.start, bounds.end + 1);
  }

  function getStepSizeForNext() {
    if (!syncEffectiveSpread()) return 1;
    const bounds = preservedBounds(currentIndex.value);
    if (bounds) return bounds.end - currentIndex.value + 1;
    if (layoutConfig.coverOffset && currentIndex.value === 0) return 1;
    return 2;
  }

  function getStepSizeForPrev() {
    if (!syncEffectiveSpread()) return 1;
    const bounds = preservedBounds(currentIndex.value);
    if (bounds) return currentIndex.value - bounds.start + 1;
    if (layoutConfig.coverOffset && currentIndex.value === 1) return 1;
    return 2;
  }

  function isNavigationInverted() {
    return layoutConfig.direction === 'rtl' && layoutConfig.rtlInvertButtons;
  }

  // ---- 渲染触发：条漫模式由 WebtoonView 响应式自渲染，翻页模式调注册函数 ----

  function requestRender(transitionDir = 'fade') {
    if (layoutConfig.direction === 'vertical') return;
    const fn = renderFn.value;
    if (fn) fn(transitionDir);
  }

  // progress service 需要 reader 形状的对象；store 内部动作传快照，避免依赖 this
  function progressSnapshot() {
    return {
      currentBook: currentBook.value,
      activePages: activePages.value,
      currentIndex: currentIndex.value,
      layoutConfig,
      paginationPending: paginationPending.value,
      takeReadingTime,
      takeReadingPages
    };
  }

  function touchProgress() {
    noteReadingActivity();
    if (readingClock && currentBook.value?.id === readingClock.bookId) {
      const prevIdx = readingClock.lastPageIndex;
      const currIdx = currentIndex.value;
      if (prevIdx !== null && currIdx !== prevIdx && Math.abs(currIdx - prevIdx) <= 2) {
        readingClock.pendingPages += 1;
      }
      readingClock.lastPageIndex = currIdx;
    }
    if (smartReading && !smartReading.readingSent && currentIndex.value !== smartReading.startIndex) {
      smartReading.progressed = true;
      updateSmartReadingVisibility();
    }
    const shelf = useShelfStore();
    scheduleProgressSave(progressSnapshot(), shelf);
  }

  // ---- 打开 / 关闭 ----

  // 首次打开该书与阅读页「恢复默认」共用的目标排版解析。
  function resolveDefaultLayoutForBook(book: Book | null): ReaderLayout {
    const next: ReaderLayout = {
      ...settings.readerDefaults,
      coverOffset: DEFAULT_READER_SETTINGS.coverOffset,
      webtoonFit: DEFAULT_READER_SETTINGS.webtoonFit,
      imageEnhance: DEFAULT_READER_SETTINGS.imageEnhance
    } as ReaderLayout;
    if (!book) return next;
    const isMangaBook = book.type === 'manga' || book.format === 'pdf';
    if (isMangaBook) next.verticalText = false;
    // PDF 版式固定、字号小，双页并排会挤成一团：首次打开默认单页
    if (book.format === 'pdf') next.spread = 1;
    if (settings.readerDefaults.directionByBook && !next.verticalText) {
      next.pagedDirection = defaultReadingDirectionForBook(book);
      if (next.direction !== 'vertical') next.direction = next.pagedDirection;
    }
    if (next.direction !== 'vertical') next.pagedDirection = next.direction;
    return next;
  }

  // 打开书籍时先套用设置页默认值，再用这本书自己的排版记录覆盖
  function applyLayoutForBook(book: Book) {
    const shelf = useShelfStore();
    const rec = shelf.progressMap[book.id];
    const saved = (rec && rec.layout) as ReaderLayout | undefined | null;
    if (!saved) {
      return resolveDefaultLayoutForBook(book);
    }
    const next: ReaderLayout = { ...settings.readerDefaults } as ReaderLayout;

    if (LAYOUT_DIRECTIONS.includes(saved.direction)) next.direction = saved.direction;
    if (typeof saved.verticalText === 'boolean') next.verticalText = saved.verticalText;
    if (typeof saved.followBookLayout === 'boolean') next.followBookLayout = saved.followBookLayout;
    if (saved.spread === 1 || saved.spread === 2) next.spread = saved.spread;
    if (typeof saved.coverOffset === 'boolean') next.coverOffset = saved.coverOffset;
    if (Number.isFinite(saved.fontSize)) next.fontSize = clampNovelFontSize(saved.fontSize);
    if (WEBTOON_FITS.includes(saved.webtoonFit)) next.webtoonFit = saved.webtoonFit;
    if (saved.fontFamily) next.fontFamily = resolveFontValue(saved.fontFamily);
    if (saved.latinFontFamily) next.latinFontFamily = resolveLatinFontValue(saved.latinFontFamily);
    if (LINE_HEIGHTS.includes(saved.lineHeight as string)) next.lineHeight = saved.lineHeight;
    if (PAGE_MARGINS.includes(saved.pageMargin as string)) next.pageMargin = saved.pageMargin;
    next.imageEnhance = IMAGE_ENHANCE_ENABLED && isValidImageEnhanceMode(saved.imageEnhance)
      ? saved.imageEnhance
      : 'off';
    // 旧版把 comic MOBI 当小说读过，ltr 只是当时的默认值；转成漫画后按书里的方向来。
    if (book.type === 'manga' && book.readingDirection === 'rtl' && next.direction === 'ltr' && rec.type !== 'manga') {
      next.direction = 'rtl';
    }
    next.pagedDirection = next.direction !== 'vertical' ? next.direction
      : saved.pagedDirection === 'ltr' || saved.pagedDirection === 'rtl' ? saved.pagedDirection : next.pagedDirection;
    return next;
  }

  const isAtDefaultLayout = computed(() => {
    const book = currentBook.value;
    if (!book) return true;
    const target = resolveDefaultLayoutForBook(book);
    const isMangaBook = book.type === 'manga' || book.format === 'pdf';
    if (
      layoutConfig.direction !== target.direction
      || layoutConfig.pagedDirection !== target.pagedDirection
      || layoutConfig.spread !== target.spread
      || layoutConfig.coverOffset !== target.coverOffset
      || layoutConfig.webtoonFit !== target.webtoonFit
    ) {
      return false;
    }
    if (isMangaBook) {
      return !IMAGE_ENHANCE_ENABLED || layoutConfig.imageEnhance === target.imageEnhance;
    }
    if (
      layoutConfig.fontSize !== target.fontSize
      || layoutConfig.fontFamily !== target.fontFamily
      || layoutConfig.latinFontFamily !== target.latinFontFamily
      || layoutConfig.lineHeight !== target.lineHeight
      || layoutConfig.pageMargin !== target.pageMargin
      || layoutConfig.verticalText !== target.verticalText
    ) {
      return false;
    }
    if (hasEpubShadowContent(book) && layoutConfig.followBookLayout !== target.followBookLayout) {
      return false;
    }
    return true;
  });

  // 原子重置当前书籍排版至「阅读默认值」（仅触发一次重分页/渲染与一次落盘）。
  function resetLayoutToDefaults() {
    const book = currentBook.value;
    if (!book) return;
    window.clearTimeout(fontPaginationTimer);
    fontPaginationTimer = 0;
    const target = resolveDefaultLayoutForBook(book);
    const isMangaBook = book.type === 'manga' || book.format === 'pdf';
    const hasShadowLayout = !isMangaBook && hasEpubShadowContent(book);

    const prevDirection = layoutConfig.direction;
    const prevSpread = layoutConfig.spread;
    const prevVerticalText = layoutConfig.verticalText;
    const prevFollowBookLayout = layoutConfig.followBookLayout;
    const prevFontSize = layoutConfig.fontSize;
    const prevFontFamily = layoutConfig.fontFamily;
    const prevLatinFontFamily = layoutConfig.latinFontFamily;
    const prevLineHeight = layoutConfig.lineHeight;
    const prevPageMargin = layoutConfig.pageMargin;

    let changed = false;
    const assign = (key: string, value: unknown) => {
      const cfg = layoutConfig as Record<string, unknown>;
      if (cfg[key] === value) return;
      cfg[key] = value;
      changed = true;
    };

    assign('direction', target.direction);
    assign('pagedDirection', target.pagedDirection);
    assign('spread', target.spread);
    assign('coverOffset', target.coverOffset);
    assign('webtoonFit', target.webtoonFit);
    if (target.direction === 'rtl') {
      layoutConfig.rtlInvertButtons = true;
    }
    if (isMangaBook) {
      assign('verticalText', false);
      assign('imageEnhance', IMAGE_ENHANCE_ENABLED ? target.imageEnhance : 'off');
    } else {
      assign('fontSize', target.fontSize);
      assign('fontFamily', target.fontFamily);
      assign('latinFontFamily', target.latinFontFamily);
      assign('lineHeight', target.lineHeight);
      assign('pageMargin', target.pageMargin);
      assign('verticalText', target.verticalText);
      if (hasShadowLayout) {
        assign('followBookLayout', target.followBookLayout);
      }
    }

    if (!changed) return;

    const toggledVertical = (prevDirection === 'vertical') !== (layoutConfig.direction === 'vertical');
    const needRepaginate = !isMangaBook && (
      toggledVertical
      || (
        layoutConfig.direction !== 'vertical' && (
          prevSpread !== layoutConfig.spread
          || prevVerticalText !== layoutConfig.verticalText
          || (hasShadowLayout && prevFollowBookLayout !== layoutConfig.followBookLayout)
          || prevFontSize !== layoutConfig.fontSize
          || prevFontFamily !== layoutConfig.fontFamily
          || prevLatinFontFamily !== layoutConfig.latinFontFamily
          || prevLineHeight !== layoutConfig.lineHeight
          || prevPageMargin !== layoutConfig.pageMargin
        )
      )
    );

    if (needRepaginate) {
      recalculateNovelPaginationAndRender();
    } else {
      requestRender('fade');
    }
    touchProgress();
  }

  function applyReaderDefaults() {
    Object.assign(layoutConfig, settings.readerDefaults);
  }

  // ---- 长篇小说增量分页 ----
  // 先同步测出当前章节，首屏马上可读；其余章节用 idle 时间片补齐。
  // 补页期间用「整章一页」占位，目录、滑条和章节导航始终有效。

  function shouldUseIncrementalNovelPagination(book: Book, layout: ReaderLayout) {
    if (book.type === 'manga' || layout.direction === 'vertical') return false;
    const chapters = book.chapters || [];
    if (chapters.some(chap => chap?.chmLazy)) return true;
    if (chapters.length >= NOVEL_INCREMENTAL_MIN_CHAPTERS) return true;
    let chars = 0;
    for (const chap of chapters) {
      chars += chap?.htmlContent?.length || 0;
      if (chars >= NOVEL_INCREMENTAL_MIN_CHARS) return true;
    }
    return false;
  }

  function cancelNovelPagination() {
    const job = novelPaginationJob;
    novelPaginationJob = null;
    paginationPending.value = false;
    if (job) {
      if (job.idle != null && typeof cancelIdleCallback === 'function') cancelIdleCallback(job.idle);
      if (job.timer != null) window.clearTimeout(job.timer);
      job.chapterSteps?.return(undefined);
      job.releaseMeasurer?.();
    }
    if (measurerEl.value) measurerEl.value.innerHTML = '';
  }

  function chapterPageRange(pages: ReaderPage[], index: number) {
    const page = pages[index];
    if (!page || typeof page.chapterIndex !== 'number') return null;
    let start = index;
    let end = index;
    while (start > 0 && pages[start - 1]?.chapterIndex === page.chapterIndex) start--;
    while (end < pages.length - 1 && pages[end + 1]?.chapterIndex === page.chapterIndex) end++;
    return { chapterIndex: page.chapterIndex, start, end };
  }

  function novelAnchorFromPages(pages: ReaderPage[], index: number) {
    const range = chapterPageRange(pages, index);
    if (!range) return null;
    return {
      chapterIndex: range.chapterIndex,
      ratio: range.end > range.start ? (index - range.start) / (range.end - range.start) : 0
    };
  }

  function novelAnchorFromProgress(book: Book) {
    const rec = shelf.progressMap[book.id];
    if (!rec) return null;
    const chapters = book.chapters || [];
    if (!chapters.length) return null;
    const savedChapterIndex = rec.chapterIndex;
    let chapterIndex = Number.isInteger(savedChapterIndex) ? (savedChapterIndex as number) : -1;
    const chapterRatio = Number(rec.chapterRatio);
    const ratio = Number.isFinite(chapterRatio) ? Math.min(1, Math.max(0, chapterRatio)) : 0;
    const splitPosition = restoreSourceChapterPosition(chapters, chapterIndex, ratio);
    if (splitPosition) return splitPosition;
    if (chapterIndex < 0 || chapterIndex >= chapters.length) {
      chapterIndex = Math.min(chapters.length - 1, Math.max(0, Math.floor((Number(rec.ratio) || 0) * chapters.length)));
    }
    return { chapterIndex, ratio };
  }

  function findAnchorIndex(pages: ReaderPage[], anchor: { chapterIndex: number; ratio: number } | null) {
    if (!anchor) return -1;
    const start = pages.findIndex(page => page.chapterIndex === anchor.chapterIndex);
    if (start < 0) return -1;
    let end = start;
    while (pages[end + 1]?.chapterIndex === anchor.chapterIndex) end++;
    const ratio = Math.min(1, Math.max(0, anchor.ratio || 0));
    return start + Math.round(ratio * (end - start));
  }

  function* planNovelPages(book: Book, layout: ReaderLayout, anchorOverride?: { chapterIndex: number; ratio: number }, measurer = measurerEl.value as HTMLElement): Generator<void, { pages: ReaderPage[]; incremental: boolean; job: NovelPaginationJob | null; restoredIndex: number; key: string }> {
    const key = book.type === 'manga' || layout.direction === 'vertical' ? '' : getNovelPaginationKey(layout);
    if (!shouldUseIncrementalNovelPagination(book, layout)) {
      return { pages: yield* buildActivePageSteps(book, layout, measurer), incremental: false, job: null, restoredIndex: -1, key };
    }

    const chapters = book.chapters || [];
    const anchor = anchorOverride === undefined ? novelAnchorFromProgress(book) : anchorOverride;
    const paginator = createNovelPaginator(book, layout, measurer);
    if (paginator.complete) {
      return { pages: paginator.pages || [], incremental: false, job: null, restoredIndex: -1, key };
    }

    const targetChapter = Math.min(chapters.length - 1, Math.max(0, anchor?.chapterIndex ?? 0));
    const paginatedChapters = new Set<number>([targetChapter]);
    yield* paginator.paginateChapterSteps(targetChapter);
    let pages = paginator.buildPages({ provisional: true });
    let restoredIndex = Math.max(0, findAnchorIndex(pages, { chapterIndex: targetChapter, ratio: anchor?.ratio ?? 0 }));
    // 双页模式下首屏配对页可能落在相邻章（如封面 + 插图章）；揭幕前将同屏可见章一并正式分页，避免先闪占位页再弹跳。
    if (isDoubleSpreadFor(book, layout) && pages.length > 1) {
      const bounds = spreadBounds(restoredIndex, pages.length, true, layout.coverOffset);
      for (let i = bounds.start; i <= bounds.end; i++) {
        const page = pages[i];
        if (page?.provisional && typeof page.chapterIndex === 'number' && !paginatedChapters.has(page.chapterIndex)) {
          paginatedChapters.add(page.chapterIndex);
          yield* paginator.paginateChapterSteps(page.chapterIndex);
        }
      }
      if (paginatedChapters.size > 1) {
        pages = paginator.buildPages({ provisional: true });
        restoredIndex = Math.max(0, findAnchorIndex(pages, { chapterIndex: targetChapter, ratio: anchor?.ratio ?? 0 }));
      }
    }
    if (paginator.isComplete()) {
      const finalPages = paginator.commitCache();
      const finalIndex = Math.max(0, findAnchorIndex(finalPages, { chapterIndex: targetChapter, ratio: anchor?.ratio ?? 0 }));
      return { pages: finalPages, incremental: true, restoredIndex: finalIndex, key, job: null };
    }
    const order: number[] = [];
    for (let distance = 1; distance < chapters.length; distance++) {
      if (targetChapter + distance < chapters.length && !paginatedChapters.has(targetChapter + distance)) order.push(targetChapter + distance);
      if (targetChapter - distance >= 0 && !paginatedChapters.has(targetChapter - distance)) order.push(targetChapter - distance);
    }

    return {
      pages,
      incremental: true,
      restoredIndex,
      key,
      job: {
        bookId: book.id, paginator, order, cursor: 0, chapterSteps: null,
        pendingChapters: new Set(), pendingSince: null, idleTimedOut: false, idle: null, timer: null
      }
    };
  }

  function visibleNovelSpread(pages: ReaderPage[], index: number) {
    const bounds = spreadBounds(index, pages.length, effectiveDouble.value, layoutConfig.coverOffset);
    return pages.slice(bounds.start, bounds.end + 1);
  }

  function sameSpread(before: ReaderPage[], after: ReaderPage[]) {
    return before.length === after.length && before.every((page, index) => {
      const next = after[index];
      return page.chapterIndex === next.chapterIndex
        && page.columnIndex === next.columnIndex
        && page.html === next.html
        && page.provisional === next.provisional;
    });
  }

  function publishNovelPagination(job: NovelPaginationJob, render = true) {
    const done = job.paginator.isComplete();
    const pages: ReaderPage[] = done ? job.paginator.commitCache() : job.paginator.buildPages({ provisional: true });
    const oldPages = activePages.value;
    const oldIndex = currentIndex.value;
    const anchor = novelAnchorFromPages(oldPages, currentIndex.value);
    const oldBounds = pagedBounds.value;
    const oldSpread = oldPages.slice(oldBounds.start, oldBounds.end + 1);
    const firstPageAnchor = oldSpread.length === 2 && oldSpread.every(page => !page.provisional)
      ? novelAnchorFromPages(oldPages, oldBounds.start)
      : null;
    const nextIndex = findAnchorIndex(pages, anchor);
    const resolvedIndex = nextIndex >= 0 ? nextIndex : Math.min(oldIndex, Math.max(0, pages.length - 1));
    if (resolvedIndex !== oldIndex) silentRemapCount.value++;
    activePages.value = pages;
    currentIndex.value = resolvedIndex;
    sliderValue.value = currentIndex.value;
    if (smartReading?.startIndex === oldIndex) smartReading.startIndex = currentIndex.value;
    const location = previousLocation.value;
    const previousIndex = findAnchorIndex(pages, location?.anchor ?? null);
    if (location && previousIndex >= 0) {
      previousLocation.value = { ...location, index: previousIndex, pageNumber: previousIndex + 1 };
    }
    let spread = visibleNovelSpread(pages, currentIndex.value);
    const sameContent = sameSpread(oldSpread, spread);
    // 前序章节后台分页扩页可能改变当前页的奇偶序号；若当前双页均已是正式排版页，
    // 保持屏幕上正在阅读的这一组页面不动，只静默更新页码，避免开书后突然自动翻页。
    const preservedStart = sameContent ? -1 : findAnchorIndex(pages, firstPageAnchor);
    const candidate = preservedStart < 0 ? [] : pages.slice(preservedStart, preservedStart + 2);
    const preserve = preservedStart >= 0 && currentIndex.value >= preservedStart
      && currentIndex.value <= preservedStart + 1 && sameSpread(oldSpread, candidate);
    preservedSpread.value = preserve ? { index: currentIndex.value, start: preservedStart } : null;
    if (preserve) spread = candidate;
    pageIndicator.value = `${spread.map(page => page.pageNumber).join('-')} / ${pages.length}`;
    job.pendingChapters.clear();
    job.pendingSince = null;
    if (done) {
      cancelNovelPagination();
      touchProgress();
    }
    if (!render) return;
    if (sameContent || preserve) remapRenderedSpread.value?.(currentIndex.value, spread, pages.length);
    else requestRender('none');
  }

  function markNovelChapterPending(job: NovelPaginationJob, chapterIndex: number) {
    job.pendingChapters.add(chapterIndex);
    job.pendingSince ??= performance.now();
  }

  function scheduleNovelPagination() {
    const job = novelPaginationJob;
    if (!job || deferOpeningPagination || job.idle !== null || job.timer !== null) return;
    if (!job.idleTimedOut && typeof requestIdleCallback === 'function') {
      job.idle = requestIdleCallback(deadline => {
        job.idle = null;
        // 空闲回调耗尽超时时限后，继续按帧间隔推进，避免每一步都再等一次超时。
        job.idleTimedOut = deadline.didTimeout;
        runNovelPaginationSlice(job, deadline.didTimeout ? null : deadline);
      }, { timeout: 220 });
    } else {
      job.timer = window.setTimeout(() => {
        job.timer = null;
        runNovelPaginationSlice(job, null);
      }, 16);
    }
  }

  function runNovelPaginationSlice(job: NovelPaginationJob, deadline: IdleDeadline | null) {
    if (novelPaginationJob !== job) return;
    if (!currentBook.value || currentBook.value.id !== job.bookId) {
      cancelNovelPagination();
      return;
    }
    const started = performance.now();
    while (job.cursor < job.order.length) {
      const chapterIndex = job.order[job.cursor];
      if (job.paginator.hasPaginatedChapter(chapterIndex) || currentBook.value?.chapters?.[chapterIndex]?.chmLazy) {
        job.cursor++;
        continue;
      }
      job.chapterSteps ??= job.paginator.paginateChapterSteps(chapterIndex);
      if (job.chapterSteps.next().done) {
        job.chapterSteps = null;
        job.cursor++;
        markNovelChapterPending(job, chapterIndex);
      }
      if (performance.now() - started >= NOVEL_PAGINATION_SLICE_MS) break;
      if (deadline && deadline.timeRemaining() <= 1) break;
    }
    if (job.pendingSince !== null && !fontPaginationTimer && !progressPointerActive.value && !isPageTurnBusy.value?.()) {
      const visibleChapterReady = visibleNovelSpread(activePages.value, currentIndex.value).some(page =>
        page.provisional && page.chapterIndex !== undefined && job.pendingChapters.has(page.chapterIndex)
      );
      if (job.paginator.isComplete() || visibleChapterReady || job.pendingChapters.size >= NOVEL_PAGINATION_BATCH_SIZE
        || job.cursor >= job.order.length
        || performance.now() - job.pendingSince >= NOVEL_PAGINATION_BATCH_WAIT_MS) {
        publishNovelPagination(job);
      }
    }
    if (novelPaginationJob === job && job.cursor >= job.order.length && job.pendingSince === null) {
      paginationPending.value = false;
      return;
    }
    scheduleNovelPagination();
  }

  let chmHydrationChain: Promise<unknown> = Promise.resolve();

  function hasLazyChmAround(book: Book, centerIndex: number, radiusBefore = 1, radiusAfter = 2) {
    const chapters = book.chapters || [];
    const start = Math.max(0, centerIndex - radiusBefore);
    const end = Math.min(chapters.length - 1, centerIndex + radiusAfter);
    for (let i = start; i <= end; i++) {
      if (chapters[i]?.chmLazy) return true;
    }
    return false;
  }

  function ensureChmChapterReady(chapterIndex: number, options: { render?: boolean } = {}): Promise<number[]> {
    const book = currentBook.value;
    const session = activeSession;
    if (!book || book.format !== 'chm' || !book.chapters?.length || book.type === 'manga') return Promise.resolve([]);
    const isCurrent = () => currentBook.value === book && activeSession === session && !session?.signal.aborted;
    const chapters = book.chapters;
    const task = chmHydrationChain.then(async (): Promise<number[]> => {
      if (!isCurrent()) return [];
      const clamped = Math.max(0, Math.min(chapters.length - 1, chapterIndex));
      if (!hasLazyChmAround(book, clamped, 1, 2)) return [];
      const loadedIndices = await hydrateChmChapterWindow(book, clamped);
      if (!isCurrent() || !loadedIndices.length) return [];
      for (const idx of loadedIndices) {
        const chap = chapters[idx];
        if (chap && !chap.chmLazy) {
          await ensureChapterImagesResolved(chap, book, session?.signal);
          if (!isCurrent()) return [];
        }
      }
      if (layoutConfig.direction === 'vertical') {
        const nextPages = activePages.value.slice();
        let updated = false;
        for (const idx of loadedIndices) {
          const chap = chapters[idx];
          const pageIdx = nextPages.findIndex(page => page.chapterIndex === idx);
          if (chap && pageIdx >= 0) {
            nextPages[pageIdx] = {
              ...nextPages[pageIdx],
              title: chap.title || nextPages[pageIdx].title,
              html: chap.chmLazy ? '' : protectInlineFootnoteMarkersHtml(chap.htmlContent || ''),
              ...(typeof chap.shadowHtml === 'string' && !chap.chmLazy ? { shadowHtml: chap.shadowHtml } : {}),
              provisional: !!chap.chmLazy
            };
            updated = true;
          }
        }
        if (updated) activePages.value = nextPages;
        return loadedIndices;
      }
      const job = novelPaginationJob;
      if (job && job.bookId === book.id) {
        if (job.chapterSteps) {
          job.chapterSteps.return(undefined);
          job.chapterSteps = null;
        }
        for (const idx of loadedIndices) {
          job.paginator.repaginateChapter?.(idx);
          markNovelChapterPending(job, idx);
        }
        publishNovelPagination(job, options.render !== false);
      }
      return loadedIndices;
    }).catch(error => {
      if (isCurrent()) console.warn('[HOMURA] CHM 章节读取失败', error);
      return [];
    });
    chmHydrationChain = task;
    return task;
  }

  function maybeEnsureChmForPageIndex(pageIndex: number) {
    const book = currentBook.value;
    if (!book || book.format !== 'chm' || book.type === 'manga') return;
    const pages = activePages.value;
    const seen = new Set<number>();
    const spread = effectiveDouble.value && layoutConfig.direction !== 'vertical'
      ? visibleNovelSpread(pages, pageIndex)
      : pages[pageIndex] ? [pages[pageIndex]] : [];
    for (const page of spread) {
      const chapterIndex = page?.chapterIndex;
      if (typeof chapterIndex !== 'number' || seen.has(chapterIndex)) continue;
      seen.add(chapterIndex);
      if (hasLazyChmAround(book, chapterIndex, 1, 2)) {
        void ensureChmChapterReady(chapterIndex);
      }
    }
  }

  function beginNovelPagination(job: NovelPaginationJob | null) {
    if (!job) return;
    novelPaginationJob = job;
    paginationPending.value = true;
    scheduleNovelPagination();
  }

  function resumeOpeningPagination() {
    schedulePdfOutlineLoad();
    if (!deferOpeningPagination) return;
    deferOpeningPagination = false;
    scheduleNovelPagination();
  }

  async function paginateOpeningBook(steps: ReturnType<typeof planNovelPages>, signal: AbortSignal) {
    let started = performance.now();
    let cancelSlice: (() => void) | undefined;
    const abort = () => {
      steps.return(undefined as never);
      cancelSlice?.();
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      if (signal.aborted) return null;
      let step = steps.next();
      while (!step.done) {
        if (performance.now() - started >= OPENING_PAGINATION_SLICE_MS) {
          await new Promise<void>(resolve => {
            const useFrame = !document.hidden && typeof requestAnimationFrame === 'function';
            const handle = useFrame ? requestAnimationFrame(() => resolve()) : window.setTimeout(resolve, 0);
            cancelSlice = () => {
              if (useFrame) cancelAnimationFrame(handle);
              else window.clearTimeout(handle);
              resolve();
            };
          });
          cancelSlice = undefined;
          if (signal.aborted) return null;
          started = performance.now();
        }
        step = steps.next();
      }
      return step.value;
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  function retireSession(session: ReadingSession) {
    if (retiredSessions.has(session)) return;
    retiredSessions.add(session);
    // 同一本书的原生压缩包句柄与缓存按书籍 ID 共用，重开应等旧句柄释放。
    const closed = session.close().catch(err => console.warn('[HOMURA] 释放阅读会话失败', err));
    closingSessions.set(session.id, closed);
    void closed.then(() => {
      if (closingSessions.get(session.id) === closed) closingSessions.delete(session.id);
    });
  }

  function cancelOpeningSession() {
    if (openingSession && openingSession !== activeSession) retireSession(openingSession);
    openingSession = null;
  }

  function resetRenderWork() {
    preservedSpread.value = null;
    cancelNovelPagination();
    cancelPdfOutlineSchedule();
    renderToken.value++;
    for (const timer of [preloadTimer.value, resizeTimer.value, fontPaginationTimer]) {
      window.clearTimeout(timer ?? undefined);
    }
    fontPaginationTimer = 0;
    activeTransitionAnims.value.forEach(animation => { try { animation.cancel(); } catch {} });
    activeTransitionAnims.value = [];
  }

  async function openBook(id: string, options: { preserveCollectionOrder?: boolean; targetSourcePath?: string; targetFragment?: string; onPreparing?: () => void; deferPagination?: boolean; [key: string]: unknown } = {}, remoteBook?: Book) {
    const metadata = remoteBook || shelf.library.find(item => item.id === id);
    if (!metadata) return false;
    cancelOpeningSession();
    if (activeSession?.id === id) {
      if (remoteBook && remoteBook !== currentBook.value) await releaseReadingResources(remoteBook);
      openingBook.value = false;
      openError.value = '';
      return true;
    }

    const sample = shelf.sampleSourceFor(id);
    const coldOpen = !sample && !remoteBook;
    let startTime = performance.now();
    const borrowedCover = remoteBook ? undefined : shelf.coverFor(metadata);
    const session: ReadingSession = createReadingSession(id, remoteBook ?? (async signal => {
      const entry = { ...metadata, cover: borrowedCover };
      if (sample) return { ...sample(), ...entry };
      startTime = performance.now();
      return readStoredBook(entry, signal, message => {
        if (activeSession === session) openError.value = t(message);
      });
    }), { borrowedCover, previousClose: closingSessions.get(id) });
    openingSession = session;
    openingBook.value = true;
    openError.value = '';
    const isCurrent = () => openingSession === session && !session.signal.aborted;
    let book: Book | null = null;
    let openingMeasurer: HTMLElement | undefined;
    try {
      book = await session.ready;
      if (!isCurrent()) return false;
      if (!book) throw new Error(t('本地存档无法读取，请重新导入'));
      const collection = shelf.collections.find(item => item.bookIds.includes(id));
      const nextLayout = applyLayoutForBook(book);
      const inheritCollectionLayout = Boolean(
        options.preserveCollectionOrder
        && currentBook.value
        && collection?.id === readingCollectionId.value
        && (currentBook.value.type === 'manga') === (book.type === 'manga')
      );
      if (inheritCollectionLayout) {
        nextLayout.direction = layoutConfig.direction;
        nextLayout.pagedDirection = layoutConfig.pagedDirection;
        nextLayout.verticalText = layoutConfig.verticalText;
        nextLayout.followBookLayout = layoutConfig.followBookLayout;
        nextLayout.spread = layoutConfig.spread;
        nextLayout.coverOffset = layoutConfig.coverOffset;
        nextLayout.fontSize = layoutConfig.fontSize;
        nextLayout.webtoonFit = layoutConfig.webtoonFit;
        nextLayout.fontFamily = layoutConfig.fontFamily;
        nextLayout.latinFontFamily = layoutConfig.latinFontFamily;
        nextLayout.lineHeight = layoutConfig.lineHeight;
        nextLayout.pageMargin = layoutConfig.pageMargin;
        nextLayout.imageEnhance = layoutConfig.imageEnhance;
        if (nextLayout.direction === 'rtl') nextLayout.rtlInvertButtons = true;
      }
      let targetChapterIndex = -1;
      if (options.targetSourcePath && book.chapters?.length) {
        const path = options.targetSourcePath.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
        const fragment = options.targetFragment ? `#${encodeURIComponent(options.targetFragment)}` : '';
        targetChapterIndex = resolveEpubLink(`/${path}${fragment}`, {}, book.chapters)?.chapterIndex ?? -1;
      }
      const explicitAnchor = targetChapterIndex >= 0 ? { chapterIndex: targetChapterIndex, ratio: 0 } : undefined;
      options.onPreparing?.();
      if (!isCurrent()) return false;
      if (book.format === 'chm' && book.chapters?.length && book.type !== 'manga') {
        const anchor = explicitAnchor ?? novelAnchorFromProgress(book);
        const targetChapter = Math.min(book.chapters.length - 1, Math.max(0, anchor?.chapterIndex ?? 0));
        if (hasLazyChmAround(book, targetChapter, 1, 2)) {
          const loaded = await hydrateChmChapterWindow(book, targetChapter);
          if (!isCurrent()) return false;
          for (const idx of loaded) {
            const chap = book.chapters[idx];
            if (chap && !chap.chmLazy) {
              await ensureChapterImagesResolved(chap, book, session.signal);
              if (!isCurrent()) return false;
            }
          }
        }
      }
      const sharedMeasurer = measurerEl.value;
      if (activeSession && book.type !== 'manga' && nextLayout.direction !== 'vertical' && sharedMeasurer?.parentElement) {
        openingMeasurer = sharedMeasurer.cloneNode(false) as HTMLElement;
        openingMeasurer.removeAttribute('id');
        sharedMeasurer.after(openingMeasurer);
      }
      const pageSteps = planNovelPages(book, nextLayout, explicitAnchor, openingMeasurer ?? undefined);
      const pagePlan = options.deferPagination ? await paginateOpeningBook(pageSteps, session.signal) : finishPagination(pageSteps);
      if (!pagePlan || !isCurrent()) return false;
      const pages = pagePlan.pages;
      if (!pages.length) throw new Error(t('没有可阅读的页面'));
      // 固定进入阅读器时的目录顺序，避免阅读进度更新后重排。
      const order = options.preserveCollectionOrder && collection?.id === currentCollection.value?.id
        ? collectionBooks.value.map(item => item.id)
        : collection ? shelf.booksInCollection(collection.id).map(item => item.id) : [];
      if (currentBook.value && currentBook.value.id !== id) {
        await flushProgress(progressSnapshot(), shelf);
        clearReadingClock();
      }
      if (!isCurrent()) return false;
      resetRenderWork();
      if (IMAGE_ENHANCE_ENABLED) clearImageEnhanceCache();
      let explicitPageIndex = -1;
      if (targetChapterIndex >= 0) {
        if (options.targetFragment) {
          explicitPageIndex = findEpubLinkPage(pages, targetChapterIndex, options.targetFragment);
        }
        if (explicitPageIndex < 0) {
          explicitPageIndex = pages.findIndex(page => page.chapterIndex === targetChapterIndex);
        }
      }
      const restoredIdx = explicitPageIndex >= 0
        ? explicitPageIndex
        : pagePlan.incremental
          ? pagePlan.restoredIndex
          : applyRestoredProgress(book, pages, shelf.progressMap);
      Object.assign(layoutConfig, nextLayout);
      activePages.value = pages;
      currentIndex.value = Math.max(0, restoredIdx);
      effectiveDouble.value = isDoubleSpreadFor(book, nextLayout);
      readingCollectionId.value = collection?.id || null;
      collectionOrderIds.value = order;
      webtoonBounds.value = { atStart: currentIndex.value === 0, atEnd: false };
      webtoonScrollRatio.value = null;
      webtoonSectionRatios.value = [];
      finishSmartReading();
      readingClock = null;
      const previousSession = activeSession;
      activeSession = session;
      currentBook.value = book;
      currentBookmarks.value = hydrateBookBookmarks(book);
      if (previousSession) retireSession(previousSession);
      if (!remoteBook) shelf.updateReadMetadata(book);
      previousLocation.value = null;
      activeNovelPaginationKey = book.type === 'manga' || nextLayout.direction === 'vertical' ? '' : (pagePlan.key || '');
      deferOpeningPagination = options.deferPagination === true;
      if (pagePlan.job && openingMeasurer) {
        pagePlan.job.releaseMeasurer = openingMeasurer.remove.bind(openingMeasurer);
        openingMeasurer = undefined;
      }
      beginNovelPagination(pagePlan.job);
      if (options.deferPagination !== true) schedulePdfOutlineLoad();
      if (book.format === 'pdf') {
        const targetPages = nextLayout.direction === 'vertical'
          ? (pages[currentIndex.value] ? [pages[currentIndex.value]!] : [])
          : getSpreadPair(currentIndex.value);
        for (const page of targetPages) {
          const item = page?.itemRef as MangaPageItem | undefined;
          if (item && !item.url) {
            void ensurePageUrlLoaded(item, { priority: 'high' }).catch(() => {});
          }
        }
      }
      // 先让旧翻页组件卸载、新组件接管渲染入口，再绘制目标书。
      await nextTick();
      if (activeSession !== session) return false;
      if (explicitPageIndex >= 0 && nextLayout.direction === 'vertical' && options.targetFragment) {
        webtoonScrollTo.value?.(explicitPageIndex, options.targetFragment);
      }
      requestRender('none');
      if (!book.remote && canStoreManagedNovel(book) && readSmartStorageConfig().enabled && typeof document !== 'undefined') {
        const openedAt = Date.now();
        smartReading = {
          book,
          session,
          openedAt,
          activeSince: document.hidden ? null : openedAt,
          activeMs: 0,
          startIndex: currentIndex.value,
          progressed: false,
          sampleSent: false,
          readingSent: false,
          coldOpenMs: coldOpen && !book.openedFromSmartArchive ? performance.now() - startTime : undefined,
          cachedOpenMs: coldOpen && book.openedFromSmartArchive ? performance.now() - startTime : undefined
        };
        document.addEventListener('visibilitychange', updateSmartReadingVisibility);
        smartReadingTimer = window.setTimeout(updateSmartReadingVisibility, SMART_STORAGE_DEFAULTS.minReadingSessionMs);
      }
      return true;
    } catch (err: unknown) {
      if (isCurrent()) {
        openError.value = t('无法打开《{0}》：{1}', { 0: book?.title ?? metadata.title, 1: (err as Error).message || t('请检查本地存档') });
        console.warn('[HOMURA] 打开书本失败', err);
      }
      return false;
    } finally {
      openingMeasurer?.remove();
      if (session !== activeSession) retireSession(session);
      if (openingSession === session) {
        openingSession = null;
        openingBook.value = false;
      }
    }
  }

  function clearOpenError() { openError.value = ''; }

  function openCollectionBook(id: string) {
    if (!collectionBooks.value.some(book => book.id === id)) return Promise.resolve(false);
    if (id === currentBook.value?.id) return Promise.resolve(true);
    return openBook(id, { preserveCollectionOrder: true });
  }

  function closeReader() {
    const snapshot = progressSnapshot();
    finishSmartReading();
    cancelOpeningSession();
    cancelPdfOutlineSchedule();
    deferOpeningPagination = false;
    openingBook.value = false;
    openError.value = '';
    readingCollectionId.value = null;
    collectionOrderIds.value = [];
    previousLocation.value = null;
    currentBookmarks.value = [];
    resetRenderWork();
    if (IMAGE_ENHANCE_ENABLED) clearImageEnhanceCache();
    activeNovelPaginationKey = '';
    void flushProgress(snapshot, shelf);
    clearReadingClock();
    const closedSession = activeSession;
    activeSession = null;
    currentBook.value = null;
    activePages.value = [];
    webtoonScrollRatio.value = null;
    webtoonSectionRatios.value = [];
    if (closedSession) retireSession(closedSession);
  }

  // ---- 排版设置 ----

  // 小说重排：保持阅读比例不变，按新窗口 / 字号 / 单双页重新切页
  function recalculateNovelPaginationAndRender() {
    window.clearTimeout(fontPaginationTimer);
    fontPaginationTimer = 0;
    const book = currentBook.value;
    if (!book || book.type === 'manga' || !measurerEl.value) return;

    const anchor = novelAnchorFromPages(activePages.value, currentIndex.value) || novelAnchorFromProgress(book);

    // 切到纵向长卷不需要测量：一章就是一页，按章节把当前位置带过去。
    if (layoutConfig.direction === 'vertical') {
      preservedSpread.value = null;
      cancelNovelPagination();
      activeNovelPaginationKey = '';
      const chapters = buildActivePages(book, layoutConfig, measurerEl.value);
      activePages.value = chapters;
      const next = anchor ? chapters.findIndex((page: ReaderPage) => page.chapterIndex === anchor.chapterIndex) : 0;
      currentIndex.value = Math.max(0, next);
      sliderValue.value = currentIndex.value;
      requestRender('none');
      touchProgress();
      return;
    }

    // 阅读器首次挂载时 stage 尺寸探测会触发一次 resize；尺寸没变就别把刚测好的分页推翻重来。
    if (getNovelPaginationKey(layoutConfig) === activeNovelPaginationKey) return;
    preservedSpread.value = null;
    cancelNovelPagination();
    deferOpeningPagination = false;
    effectiveDouble.value = canUseDoubleSpread();
    const pagePlan = finishPagination(planNovelPages(book, layoutConfig, anchor ?? undefined));
    activeNovelPaginationKey = pagePlan.key || '';
    activePages.value = pagePlan.pages;
    const nextIndex = findAnchorIndex(pagePlan.pages, anchor);
    currentIndex.value = Math.max(0, Math.min(pagePlan.pages.length - 1, nextIndex >= 0 ? nextIndex : 0));
    sliderValue.value = currentIndex.value;
    beginNovelPagination(pagePlan.job);
    requestRender('none');
    touchProgress();
  }

  // 窗口尺寸 / 视口高度变化：漫画只在单双页档位变化时重渲染，小说则重新分页
  function handleViewportChange() {
    if (!currentBook.value || layoutConfig.direction === 'vertical') return;
    window.clearTimeout(resizeTimer.value ?? undefined);
    resizeTimer.value = window.setTimeout(() => {
      if (!currentBook.value || layoutConfig.direction === 'vertical') return;
      if (currentBook.value.type === 'manga') {
        const next = canUseDoubleSpread();
        if (next !== effectiveDouble.value) {
          effectiveDouble.value = next;
          requestRender('none');
        }
      } else {
        recalculateNovelPaginationAndRender();
      }
    }, 180);
  }

  function setDirection(dir: string) {
    if (!LAYOUT_DIRECTIONS.includes(dir)) return;
    const prevDir = layoutConfig.direction;
    if (dir !== 'vertical') layoutConfig.pagedDirection = dir;
    else if (prevDir !== 'vertical') layoutConfig.pagedDirection = prevDir;
    layoutConfig.direction = dir;
    if (dir === 'rtl') {
      layoutConfig.rtlInvertButtons = true;
    }
    if (currentBook.value && currentBook.value.type !== 'manga' && (prevDir === 'vertical' || dir === 'vertical')) {
      recalculateNovelPaginationAndRender();
    } else {
      requestRender('fade');
    }
    touchProgress();
  }

  function setTransitionStyle(style: string) {
    if (!TRANSITION_OPTIONS.some(option => option.value === style)) return;
    if (style === 'scroll') {
      if (layoutConfig.direction !== 'vertical') setDirection('vertical');
    } else {
      theme.setTransitionStyle(style);
      if (layoutConfig.direction === 'vertical') setDirection(layoutConfig.pagedDirection);
    }
  }

  function setSpreadCount(count: number) {
    layoutConfig.spread = count;
    if (layoutConfig.direction === 'vertical') {
      layoutConfig.direction = layoutConfig.pagedDirection;
    }
    if (currentBook.value && currentBook.value.type !== 'manga') {
      recalculateNovelPaginationAndRender();
    } else {
      requestRender('fade');
    }
  }

  function toggleCoverOffset() {
    layoutConfig.coverOffset = !layoutConfig.coverOffset;
    requestRender('fade');
  }

  function setWebtoonFit(fit: string) {
    if (!WEBTOON_FITS.includes(fit) || layoutConfig.webtoonFit === fit) return;
    layoutConfig.webtoonFit = fit;
    touchProgress();
  }

  function setImageEnhance(mode: string) {
    if (!IMAGE_ENHANCE_ENABLED) {
      if (layoutConfig.imageEnhance !== 'off') layoutConfig.imageEnhance = 'off';
      return;
    }
    if (!isValidImageEnhanceMode(mode) || layoutConfig.imageEnhance === mode) return;
    layoutConfig.imageEnhance = mode;
    touchProgress();
  }

  function setFontSize(value: number) {
    if (!currentBook.value || currentBook.value.type === 'manga' || !Number.isFinite(Number(value))) return;
    const size = clampNovelFontSize(Number(value));
    if (size === layoutConfig.fontSize) return;
    layoutConfig.fontSize = size;
    // 先让当前页立即反馈新字号，再在停止拖动后统一重排整本。
    // 拖一次滑块会触发几十个 input 事件，逐次同步分页会直接卡死主线程。
    touchProgress();
    window.clearTimeout(fontPaginationTimer);
    fontPaginationTimer = window.setTimeout(() => {
      fontPaginationTimer = 0;
      recalculateNovelPaginationAndRender();
    }, 140);
  }

  // delta 即像素步长，由调用方决定（组件传 ±NOVEL_FONT_STEP），store 不再二次归一步长。
  function changeFontSize(delta: number) {
    if (!delta) return;
    setFontSize(layoutConfig.fontSize + delta);
  }

  // 字体 / 行距 / 页边距都会改写每行字数，必须整本重排；漫画与条漫只刷新视图。
  function updateNovelTypography(patch: Record<string, unknown>) {
    let changed = false;
    for (const [key, value] of Object.entries(patch)) {
      if ((layoutConfig as Record<string, any>)[key] === value) continue;
      (layoutConfig as Record<string, any>)[key] = value;
      changed = true;
    }
    if (!changed) return;
    if (currentBook.value && currentBook.value.type !== 'manga' && layoutConfig.direction !== 'vertical') {
      recalculateNovelPaginationAndRender();
    } else {
      requestRender('fade');
      touchProgress();
    }
  }

  function setFontFamily(value: string) {
    if (!isValidFontValue(value)) return;
    updateNovelTypography({ fontFamily: value });
  }

  function setLatinFontFamily(value: string) {
    if (!isValidLatinFontValue(value)) return;
    updateNovelTypography({ latinFontFamily: value });
  }

  function setLineHeight(value: string) {
    if (!LINE_HEIGHTS.includes(value)) return;
    updateNovelTypography({ lineHeight: value });
  }

  function setPageMargin(value: string) {
    if (!PAGE_MARGINS.includes(value)) return;
    updateNovelTypography({ pageMargin: value });
  }

  function setVerticalText(value: boolean) {
    if (!currentBook.value || currentBook.value.type === 'manga' || layoutConfig.direction === 'vertical') return;
    const vertical = !!value;
    const patch: Record<string, unknown> = { verticalText: vertical };
    if (settings.readerDefaults.verticalAutoRtl) {
      const linkedDir = vertical ? 'rtl' : 'ltr';
      patch.direction = linkedDir;
      patch.pagedDirection = linkedDir;
      if (vertical) patch.rtlInvertButtons = true;
    }
    updateNovelTypography(patch);
    touchProgress();
  }

  function setFollowBookLayout(value: boolean) {
    if (!currentBook.value || !hasEpubShadowContent(currentBook.value)) return;
    updateNovelTypography({ followBookLayout: !!value });
    touchProgress();
  }

  async function setCustomCover(file: File | null) {
    const id = currentBook.value?.id;
    if (!id) return;
    await shelf.setBookCover(id, file);
  }

  // ---- 翻页 ----

  function turnPage(forward: boolean) {
    if (!currentBook.value || openingBook.value) return;
    const vertical = layoutConfig.direction === 'vertical';
    const total = activePages.value.length;
    if (!vertical && isAtPagedBoundary(forward)) {
      if (total > 0 && (!forward || !paginationPending.value)) {
        toast.info(t(forward ? '已经是最后一页了' : '已经是第一页了'), {
          id: 'reader-page-boundary',
          duration: 1800
        });
      }
      return;
    }
    logRuntimeOperation(forward ? '阅读下一页' : '阅读上一页', `${currentBook.value.title} · 第 ${currentIndex.value + 1}/${total} 页`);
    if (vertical) {
      webtoonScrollBy.value?.(forward ? 1 : -1);
      maybeEnsureChmForPageIndex(currentIndex.value);
      return;
    }
    const step = forward ? getStepSizeForNext() : getStepSizeForPrev();
    const target = pageTurnTarget(currentIndex.value, total, step, forward);
    if (target === null) return;
    preservedSpread.value = null;
    currentIndex.value = target;
    maybeEnsureChmForPageIndex(target);
    requestRender(forward === (layoutConfig.direction !== 'rtl') ? 'enter-from-right' : 'enter-from-left');
  }

  function goNextPage() { return turnPage(true); }

  function goPrevPage() { return turnPage(false); }

  function onLeftButtonClick() {
    if (isNavigationInverted()) goNextPage();
    else goPrevPage();
  }

  function onRightButtonClick() {
    if (isNavigationInverted()) goPrevPage();
    else goNextPage();
  }

  // 记录当前屏的位置快照，供目录跳读后回退
  function captureLocation() {
    const page = activePages.value[currentIndex.value];
    if (!page) return null;
    return {
      index: currentIndex.value,
      anchor: novelAnchorFromPages(activePages.value, currentIndex.value),
      pageNumber: Number(page.pageNumber) || currentIndex.value + 1
    };
  }

  // 目录 / 页码跳读：先记住起点，跳完若仍在同一屏就不显示返回按钮
  function jumpToPage(index: number, fragment?: string) {
    if (!currentBook.value) return;
    const total = activePages.value.length;
    if (!total) return;
    const target = Math.max(0, Math.min(total - 1, parseInt(String(index), 10) || 0));
    logRuntimeOperation('跳转阅读位置', `${currentBook.value.title} · 第 ${currentIndex.value + 1} 页 → 第 ${target + 1} 页`);
    const origin = captureLocation();
    const from = pagedBounds.value.start;
    onSliderInput(target, fragment);
    if (!origin) return;
    const now = pagedBounds.value.start;
    previousLocation.value = from !== now
      ? { ...origin, expiresAt: Date.now() + RETURN_LOCATION_BUTTON_DURATION_MS }
      : null;
  }

  function resolveChapterLinkPageIndex(
    targetChapter: number,
    fragment: string,
    { fallbackToChapterStart = false } = {}
  ) {
    const job = novelPaginationJob;
    if (job && (!job.paginator.hasPaginatedChapter(targetChapter) || job.pendingChapters.has(targetChapter))) {
      let pages;
      if (job.chapterSteps && job.order[job.cursor] === targetChapter) {
        pages = finishPagination(job.chapterSteps);
        job.chapterSteps = null;
        job.cursor++;
      } else {
        // 另一章的 generator 暂存了测量 DOM，目标章测量前先结束它，游标留在原章。
        if (job.chapterSteps && !job.paginator.hasPaginatedChapter(targetChapter)) {
          job.chapterSteps.return(undefined);
          job.chapterSteps = null;
        }
        pages = job.paginator.paginateChapter(targetChapter);
      }
      markNovelChapterPending(job, targetChapter);
      const offset = pages ? findEpubLinkPage(pages, targetChapter, fragment) : -1;
      if (offset >= 0 || fallbackToChapterStart) {
        publishNovelPagination(job, false);
        const baseIndex = activePages.value.findIndex(page => page.chapterIndex === targetChapter);
        if (baseIndex >= 0) return offset >= 0 ? baseIndex + offset : baseIndex;
      }
      return -1;
    }
    const exact = findEpubLinkPage(activePages.value, targetChapter, fragment);
    if (exact >= 0 || !fallbackToChapterStart) return exact;
    return activePages.value.findIndex(page => page.chapterIndex === targetChapter);
  }

  function tryOpenFootnotePreview(
    link: HTMLAnchorElement,
    sourceChapterIndex: number,
    options: { x?: number; y?: number; anchorRect?: FootnoteAnchorRect } = {}
  ): boolean | Promise<boolean> {
    const book = currentBook.value;
    if (!book || (book.format !== 'epub' && book.format !== 'chm') || openingBook.value) return false;
    const href = (link.getAttribute('href') || '').trim();
    if (!href || /^https?:\/\//i.test(href)) return false;
    const chapters = book.chapters || [];
    const source = chapters[sourceChapterIndex];
    if (!source) return false;
    const target = resolveEpubLink(href, source, chapters);
    if (!target || !isLikelyFootnoteLink(link, target)) return false;
    const targetChapter = target.chapterIndex;
    const openFromChapters = (anchorRect?: FootnoteAnchorRect) => {
      const content = extractFootnoteContent(target, chapters, {
        sourceLinkId: link.id || link.getAttribute('name') || undefined,
        linkText: link.textContent || ''
      });
      if (!content) return false;
      ui.openFootnotePreview({
        label: formatFootnoteLabel(link.textContent || ''),
        chapterTitle: content.chapterTitle,
        html: content.html,
        targetHref: href,
        sourceChapterIndex,
        targetChapterIndex: targetChapter,
        targetFragment: target.fragment,
        anchorRect: anchorRect ?? options.anchorRect ?? getLinkAnchorRect(link, options.x, options.y)
      });
      return true;
    };
    if (book.format === 'chm' && chapters[targetChapter]?.chmLazy) {
      const anchorRect = options.anchorRect ?? getLinkAnchorRect(link, options.x, options.y);
      return ensureChmChapterReady(targetChapter, { render: false }).then(() => {
        if (currentBook.value !== book || openingBook.value || chapters[targetChapter]?.chmLazy) return false;
        return openFromChapters(anchorRect);
      });
    }
    return openFromChapters();
  }

  async function followEpubLink(href: string, sourceChapterIndex: number) {
    const book = currentBook.value;
    if (!book || (book.format !== 'epub' && book.format !== 'chm') || openingBook.value) return;
    if (/^https?:\/\//i.test(href.trim())) {
      void openReadingUrl(href).catch(error => console.warn('[HOMURA] 正文外链打开失败', error));
      return;
    }
    const chapters = book.chapters || [];
    const source = chapters[sourceChapterIndex];
    if (!source) return;
    const target = resolveEpubLink(href, source, chapters);
    if (!target) return;
    const targetChapter = target.chapterIndex;
    if (book.format === 'chm' && chapters[targetChapter]?.chmLazy) {
      await ensureChmChapterReady(targetChapter, { render: false });
      if (currentBook.value !== book || openingBook.value || chapters[targetChapter]?.chmLazy) return;
    }
    const index = resolveChapterLinkPageIndex(targetChapter, target.fragment);
    if (index < 0) {
      console.warn('[HOMURA] 正文链接目标不存在', href);
      return;
    }
    jumpToPage(index, target.fragment);
  }

  async function jumpToOutlineEntry(chapterIndex: number, fragment?: string) {
    const book = currentBook.value;
    if (!book || openingBook.value) return;
    const chapters = book.chapters || [];
    if (chapterIndex < 0 || chapterIndex >= chapters.length) return;
    if (book.format === 'chm' && chapters[chapterIndex]?.chmLazy) {
      await ensureChmChapterReady(chapterIndex, { render: false });
      if (currentBook.value !== book || openingBook.value || chapters[chapterIndex]?.chmLazy) return;
    }
    if (layoutConfig.direction === 'vertical') {
      const index = activePages.value.findIndex(page => page.chapterIndex === chapterIndex);
      if (index >= 0) jumpToPage(index, fragment || undefined);
      return;
    }
    const index = resolveChapterLinkPageIndex(chapterIndex, fragment || '', { fallbackToChapterStart: true });
    if (index >= 0) {
      jumpToPage(index, fragment || undefined);
    }
  }

  function flushCurrentProgress() {
    if (!currentBook.value) return Promise.resolve();
    return flushProgress(progressSnapshot(), shelf);
  }

  async function jumpToSourcePath(targetSourcePath: string, targetFragment?: string) {
    const book = currentBook.value;
    if (!book || openingBook.value || !targetSourcePath || !book.chapters?.length) return false;
    const path = targetSourcePath.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
    const fragment = targetFragment ? `#${encodeURIComponent(targetFragment)}` : '';
    const resolved = resolveEpubLink(`/${path}${fragment}`, {}, book.chapters);
    if (!resolved) return false;
    await jumpToOutlineEntry(resolved.chapterIndex, resolved.fragment || targetFragment || undefined);
    return true;
  }

  // 回到跳读前的那一屏：优先按锚点还原，排版变化后也不会漂到别的章节
  function returnToPreviousLocation() {
    const target = previousLocation.value;
    if (!target || !currentBook.value) return;
    if (Date.now() >= target.expiresAt) {
      previousLocation.value = null;
      return;
    }
    const total = activePages.value.length;
    if (!total) return;
    previousLocation.value = null;
    preservedSpread.value = null;
    let index = target.index;
    if (target.anchor) {
      const resolved = findAnchorIndex(activePages.value, target.anchor);
      if (resolved >= 0) index = resolved;
    }
    index = Math.max(0, Math.min(total - 1, index));
    logRuntimeOperation('返回上次阅读位置', `${currentBook.value.title} · 第 ${currentIndex.value + 1} 页 → 第 ${index + 1} 页`);
    if (layoutConfig.direction === 'vertical') {
      currentIndex.value = index;
      if (webtoonScrollTo.value) webtoonScrollTo.value(index);
      touchProgress();
      return;
    }
    const forward = index > currentIndex.value;
    const slideDir = forward
      ? (layoutConfig.direction === 'rtl' ? 'enter-from-left' : 'enter-from-right')
      : (layoutConfig.direction === 'rtl' ? 'enter-from-right' : 'enter-from-left');
    currentIndex.value = index;
    requestRender(slideDir);
    touchProgress();
  }

  function hydrateBookBookmarks(book: Book): BookBookmark[] {
    const list = listBookBookmarks(book.id);
    if (!list.length || book.type === 'manga' || !book.chapters?.length) return list;
    let changed = false;
    const updated = list.map(item => {
      const needsExcerpt = !item.excerpt || item.excerpt.trim() === item.chapterTitle.trim();
      if (!needsExcerpt || !Number.isInteger(item.chapterIndex) || item.chapterIndex < 0) return item;
      const chapter = book.chapters?.[item.chapterIndex];
      if (!chapter || chapter.chmLazy) return item;
      const nextExcerpt = extractBookmarkExcerpt(null, {
        chapter,
        chapterRatio: item.chapterRatio,
        chapterTitle: item.chapterTitle
      });
      if (!nextExcerpt || nextExcerpt === item.excerpt) return item;
      changed = true;
      return { ...item, excerpt: nextExcerpt };
    });
    return changed ? saveBookBookmarks(book.id, updated) : list;
  }

  function toggleCurrentBookmark() {
    const book = currentBook.value;
    const pages = activePages.value;
    if (!book || !pages.length) return false;
    const isVertical = layoutConfig.direction === 'vertical';
    const start = isVertical ? currentIndex.value : pagedBounds.value.start;
    const end = isVertical ? currentIndex.value : pagedBounds.value.end;
    const existing = findMatchingBookmarksForRange(currentBookmarks.value, pages, start, end);
    if (existing.length) {
      const removeIds = new Set(existing.map(item => item.id));
      currentBookmarks.value = saveBookBookmarks(
        book.id,
        currentBookmarks.value.filter(item => !removeIds.has(item.id))
      );
      logRuntimeOperation('移除书签', `${book.title} · 第 ${currentIndex.value + 1} 页`);
      return false;
    }
    const idx = Math.max(0, Math.min(pages.length - 1, currentIndex.value));
    const page = pages[idx];
    const anchor = novelAnchorFromPages(pages, idx);
    const chapterIndex = anchor?.chapterIndex
      ?? (typeof page?.chapterIndex === 'number' ? page.chapterIndex : -1);
    const chapter = chapterIndex >= 0 ? book.chapters?.[chapterIndex] : undefined;
    const chapterTitle = String(
      page?.chapterTitle
      || chapter?.title
      || page?.title
      || (chapterIndex >= 0 ? t('第 {0} 章', { 0: chapterIndex + 1 }) : book.title)
    ).trim();
    const pageNumber = Number(page?.pageNumber) || idx + 1;
    const excerpt = extractBookmarkExcerpt(page, {
      chapter,
      chapterRatio: anchor?.ratio ?? 0,
      chapterTitle,
      fallbackLabel: book.type === 'manga' ? t('第 {0} 页', { 0: pageNumber }) : ''
    });
    const created: BookBookmark = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      bookId: book.id,
      chapterIndex,
      chapterRatio: anchor?.ratio ?? 0,
      pageIndex: idx,
      pageNumber,
      chapterTitle,
      excerpt,
      createdAt: Date.now()
    };
    currentBookmarks.value = saveBookBookmarks(book.id, [created, ...currentBookmarks.value]);
    logRuntimeOperation('添加书签', `${book.title} · ${chapterTitle}`);
    return true;
  }

  function removeBookmark(id: string) {
    const book = currentBook.value;
    if (!book) return;
    currentBookmarks.value = saveBookBookmarks(
      book.id,
      currentBookmarks.value.filter(item => item.id !== id)
    );
  }

  async function jumpToBookmark(bookmark: BookBookmark) {
    const book = currentBook.value;
    if (!book || openingBook.value) return;
    if (
      book.format === 'chm'
      && Number.isInteger(bookmark.chapterIndex)
      && bookmark.chapterIndex >= 0
      && book.chapters?.[bookmark.chapterIndex]?.chmLazy
    ) {
      await ensureChmChapterReady(bookmark.chapterIndex, { render: false });
      if (currentBook.value !== book || openingBook.value) return;
    }
    if (
      layoutConfig.direction !== 'vertical'
      && novelPaginationJob
      && Number.isInteger(bookmark.chapterIndex)
      && bookmark.chapterIndex >= 0
    ) {
      resolveChapterLinkPageIndex(bookmark.chapterIndex, '', { fallbackToChapterStart: true });
    }
    const targetIndex = resolveBookmarkPageIndex(bookmark, activePages.value);
    jumpToPage(targetIndex);
  }

  function onSliderInput(val: string | number, fragment?: string) {
    preservedSpread.value = null;
    currentIndex.value = parseInt(String(val), 10) || 0;
    maybeEnsureChmForPageIndex(currentIndex.value);
    if (layoutConfig.direction === 'vertical') {
      if (webtoonScrollTo.value) webtoonScrollTo.value(currentIndex.value, fragment);
      pageIndicator.value = `${currentIndex.value + 1} / ${activePages.value.length}`;
      sliderValue.value = currentIndex.value;
      touchProgress();
      return;
    }
    requestRender('fade');
  }

  function jumpToWebtoonRatio(ratio: number) {
    if (!currentBook.value || layoutConfig.direction !== 'vertical') return;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
    webtoonScrollRatio.value = clamped;
    if (webtoonScrollToRatio.value) {
      webtoonScrollToRatio.value(clamped);
      return;
    }
    const total = activePages.value.length;
    if (!total) return;
    jumpToPage(Math.round(clamped * (total - 1)));
  }

  return {
    currentBook,
    currentCollection,
    collectionBooks,
    atFirstPage,
    atLastPage,
    isAtPagedBoundary,
    webtoonBounds,
    webtoonScrollRatio,
    webtoonSectionRatios,
    openingBook,
    openError,
    clearOpenError,
    openCollectionBook,
    currentIndex,
    activePages,
    renderToken,
    lastWheelTurnTime,
    currentStageModeKey,
    activeBufferSlot,
    activeTransitionAnims,
    preloadTimer,
    resizeTimer,
    paginationPending,
    silentRemapCount,
    measurerEl,
    renderFn,
    remapRenderedSpread,
    isPageTurnBusy,
    progressPointerActive,
    webtoonScrollBy,
    webtoonScrollTo,
    webtoonScrollToRatio,
    webtoonIndexAtRatio,
    pageIndicator,
    sliderValue,
    layoutConfig,
    transitionStyle,
    effectiveDouble,
    getSpreadPair,
    getStepSizeForNext,
    getStepSizeForPrev,
    isNavigationInverted,
    requestRender,
    touchProgress,
    startReadingTime,
    noteReadingActivity,
    resumeReadingTime,
    takeReadingTime,
    takeReadingPages,
    openBook,
    resumeOpeningPagination,
    pdfOutlineRevision,
    ensurePdfOutlineLoaded,
    openRemoteBook: (book: Book) => openBook(book.id, {}, book),
    closeReader,
    recalculateNovelPaginationAndRender,
    handleViewportChange,
    applyReaderDefaults,
    isAtDefaultLayout,
    resetLayoutToDefaults,
    setDirection,
    setTransitionStyle,
    setSpreadCount,
    toggleCoverOffset,
    setWebtoonFit,
    setImageEnhance,
    changeFontSize,
    setFontSize,
    setFontFamily,
    setLatinFontFamily,
    setLineHeight,
    setPageMargin,
    setVerticalText,
    setFollowBookLayout,
    setCustomCover,
    goNextPage,
    goPrevPage,
    onLeftButtonClick,
    onRightButtonClick,
    onSliderInput,
    previousLocation,
    canReturnToPreviousLocation,
    jumpToPage,
    jumpToOutlineEntry,
    jumpToSourcePath,
    flushCurrentProgress,
    ensureChmChapterReady,
    jumpToWebtoonRatio,
    tryOpenFootnotePreview,
    followEpubLink,
    returnToPreviousLocation,
    currentBookmarks,
    isCurrentBookmarked,
    toggleCurrentBookmark,
    removeBookmark,
    jumpToBookmark
  };
});
