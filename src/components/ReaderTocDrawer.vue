<template>
  <MobileBottomSheet
    ref="sheet"
    reader
    side="left"
    tall
    inline-tabs
    :open="tocOpen"
    panel-id="reader-toc-drawer"
    title-id="reader-toc-title"
    :title="t('目录')"
    :close-label="t('关闭目录')"
    body-class="reader-toc-scroll"
    @close="ui.closeToc()"
    @cancel="ui.closeToc()"
    @opened="scrollCurrentIntoView"
  >
    <template #status>
      <MdSegmentedControl
        class="reader-toc-tabs"
        data-sheet-no-drag
        :model-value="activeTab"
        :options="tabs"
        tab-id-prefix="reader-toc"
        :aria-label="t('目录分类')"
        @update:model-value="activeTab = String($event)"
      />
    </template>

    <section
      v-show="activeTab === 'book'"
      id="reader-toc-panel-book"
      class="md-drawer-tab-panel"
      role="tabpanel"
      aria-labelledby="reader-toc-tab-book"
    >
      <nav
        v-if="!isManga || pdfOutline.length || chmOutline.length"
        ref="bookListRef"
        class="reader-toc-card reader-toc-list"
        :aria-label="tocAriaLabel"
      >
        <div class="reader-toc-root-wrap" :class="{ 'has-tree-stem': tocVisibleRows.length > 0 }">
          <div class="reader-toc-summary is-book-root">
            <M3Shape
              class="reader-toc-summary-badge"
              name="cookie-7"
              :size="40"
              :icon="hasTreeToc ? 'auto_stories' : 'collections_bookmark'"
              :icon-size="18"
              tone="primary"
            />
            <div class="reader-toc-summary-copy">
              <h3 :title="reader.currentBook?.title">{{ reader.currentBook?.title }}</h3>
              <p>{{ tocSubtitle }}</p>
            </div>
          </div>
        </div>
        <TocTreeList
          v-if="tocVisibleRows.length > 0"
          ref="tocTreeRef"
          :connected-root="true"
          :visible-rows="visibleTocRows"
          :total-count="tocVisibleRows.length"
          :label="tocAriaLabel"
          :current-marker="pdfOutline.length ? 'page' : 'true'"
          :virtualized="isVirtualized"
          :start-index="virtualRange.start"
          :top-spacer="virtualRange.topSpacer"
          :bottom-spacer="virtualRange.bottomSpacer"
          @select="onSelectTocRow"
          @toggle="toggleTreeNode"
        />
        <p v-else class="reader-toc-empty">{{ t('暂无章节信息') }}</p>
      </nav>

      <nav
        v-else-if="mangaToc.length"
        class="reader-toc-card reader-toc-list"
        :aria-label="t('漫画章节')"
      >
        <div class="reader-toc-root-wrap">
          <div class="reader-toc-summary is-book-root">
            <M3Shape
              class="reader-toc-summary-badge"
              name="cookie-7"
              :size="40"
              icon="auto_stories"
              :icon-size="18"
              tone="primary"
            />
            <div class="reader-toc-summary-copy">
              <h3 :title="reader.currentBook?.title">{{ reader.currentBook?.title }}</h3>
              <p>{{ tocSubtitle }}</p>
            </div>
          </div>
        </div>
        <button
          v-for="(entry, idx) in mangaToc"
          :key="idx"
          type="button"
          class="md-drawer-list-item"
          :class="{ 'is-active': idx === currentMangaEntryIndex }"
          :style="{ paddingInlineStart: `${12 + Math.min(entry.depth, 4) * 16}px` }"
          :title="entry.title"
          :aria-current="idx === currentMangaEntryIndex ? 'true' : undefined"
          @click="jumpTo(entry.pageIndex)"
        >
          <span class="md-drawer-item-label">{{ entry.title }}</span>
          <MdIcon v-if="idx === currentMangaEntryIndex" class="reader-toc-current" name="auto_stories" :size="18" />
        </button>
      </nav>

      <nav
        v-else
        ref="mangaGrid"
        class="reader-toc-card reader-toc-pages"
        :class="{ 'is-virtual': largeMangaGrid }"
        :aria-label="t('漫画页码')"
        tabindex="-1"
        @keydown="onMangaGridKeydown"
      >
        <div class="reader-toc-summary is-book-root is-grid-header">
          <M3Shape
            class="reader-toc-summary-badge"
            name="cookie-7"
            :size="40"
            icon="auto_stories"
            :icon-size="18"
            tone="primary"
          />
          <div class="reader-toc-summary-copy">
            <h3 :title="reader.currentBook?.title">{{ reader.currentBook?.title }}</h3>
            <p>{{ tocSubtitle }}</p>
          </div>
        </div>
        <div class="reader-toc-pages-inner">
          <div v-if="mangaRange.topSpacer" :style="{ height: `${mangaRange.topSpacer}px` }" aria-hidden="true"></div>
          <div class="md-toc-grid" :style="largeMangaGrid ? { gridTemplateColumns: `repeat(${mangaColumns}, minmax(0, 1fr))` } : undefined">
            <button
              v-for="page in mangaRange.end - mangaRange.start"
              :key="mangaRange.start + page"
              type="button"
              class="md-toc-page"
              :class="{ 'is-active': mangaRange.start + page - 1 === reader.currentIndex }"
              :data-page-number="mangaRange.start + page"
              :aria-label="t('跳转到第 {0} 页', { 0: mangaRange.start + page })"
              :aria-current="mangaRange.start + page - 1 === reader.currentIndex ? 'page' : undefined"
              :tabindex="largeMangaGrid ? (mangaRange.start + page - 1 === mangaTabIndex ? 0 : -1) : undefined"
              @focus="mangaFocusIndex = mangaRange.start + page - 1"
              @click="jumpTo(mangaRange.start + page - 1)"
            >{{ mangaRange.start + page }}</button>
          </div>
          <div v-if="mangaRange.bottomSpacer" :style="{ height: `${mangaRange.bottomSpacer}px` }" aria-hidden="true"></div>
        </div>
      </nav>
    </section>

    <section
      v-show="activeTab === 'bookmarks'"
      id="reader-toc-panel-bookmarks"
      class="md-drawer-tab-panel"
      role="tabpanel"
      aria-labelledby="reader-toc-tab-bookmarks"
    >
      <div class="reader-toc-bookmarks">
        <div class="reader-bookmark-search" data-sheet-no-drag>
          <MdIcon name="search" :size="18" class="reader-bookmark-search-icon" />
          <input
            v-model="bookmarkQuery"
            class="reader-bookmark-search-input"
            type="search"
            :placeholder="t('搜索书签')"
            :aria-label="t('搜索书签')"
          />
          <span v-if="bookmarks.length && !bookmarkQuery" class="reader-bookmark-count" aria-hidden="true">{{ bookmarks.length }}</span>
          <button
            v-if="bookmarkQuery"
            type="button"
            class="reader-bookmark-search-clear"
            :aria-label="t('清空搜索')"
            @click="bookmarkQuery = ''"
          >
            <MdIcon name="close" :size="16" />
          </button>
        </div>

        <ul v-if="filteredBookmarks.length" class="reader-bookmark-list" :aria-label="t('书签')">
          <li v-for="item in filteredBookmarks" :key="item.id" class="reader-toc-card reader-bookmark-item">
            <button
              type="button"
              class="reader-bookmark-jump reader-bookmark-btn is-jump"
              @click="jumpToBookmarkItem(item)"
            >
              <span class="reader-bookmark-head">
                <MdIcon name="bookmark" :filled="true" :size="16" class="reader-bookmark-icon" />
                <span class="reader-bookmark-chapter-text" :title="item.chapterTitle">{{ item.chapterTitle }}</span>
              </span>
              <span
                v-if="item.excerpt"
                class="reader-bookmark-paper"
                :class="bookmarkPaperClass"
                :data-mode="bookmarkPreviewMode"
                :data-black="bookmarkPreviewBlack"
              >
                <span class="reader-bookmark-excerpt" :style="{ fontFamily: bookmarkFontStack }">{{ item.excerpt }}</span>
              </span>
              <span class="reader-bookmark-foot">
                <span class="reader-bookmark-meta-text">
                  <span>{{ t('第 {0} 页', { 0: item.pageNumber }) }}</span>
                  <span class="reader-bookmark-dot" aria-hidden="true">·</span>
                  <time>{{ formatBookmarkTime(item.createdAt, t) }}</time>
                </span>
                <MdIcon name="chevron_right" :size="15" class="reader-bookmark-chevron" />
              </span>
            </button>
            <button
              type="button"
              class="reader-bookmark-delete reader-bookmark-btn is-delete"
              :title="t('删除')"
              :aria-label="t('删除')"
              @click.stop="removeBookmarkItem(item.id)"
            >
              <MdIcon name="delete" :size="15" />
            </button>
          </li>
        </ul>

        <div v-else class="reader-toc-card reader-bookmark-empty">
          <M3Shape
            name="cookie-7"
            :size="48"
            icon="bookmark"
            :icon-size="22"
            tone="primary"
          />
          <p class="reader-bookmark-empty-title">{{ bookmarks.length ? t('没有找到匹配的书签') : t('还没有书签') }}</p>
          <p v-if="!bookmarks.length" class="reader-bookmark-empty-hint">{{ t('点击阅读页右上角的书签图标即可添加') }}</p>
        </div>
      </div>
    </section>

    <section
      v-if="reader.currentCollection"
      v-show="activeTab === 'collection'"
      id="reader-toc-panel-collection"
      class="md-drawer-tab-panel"
      role="tabpanel"
      aria-labelledby="reader-toc-tab-collection"
    >
      <nav class="reader-toc-card reader-toc-list" :aria-label="t('本书库书本顺序')">
        <div class="reader-toc-summary is-collection-root is-list-header">
          <M3Shape
            class="reader-toc-summary-badge"
            name="clover-4"
            :size="40"
            icon="collections_bookmark"
            :icon-size="18"
            tone="secondary"
          />
          <div class="reader-toc-summary-copy">
            <h3 :title="reader.currentCollection.title">{{ reader.currentCollection.title }}</h3>
            <p>{{ t('{0} 本 · 按书库顺序阅读', { 0: reader.collectionBooks.length }) }}</p>
          </div>
        </div>
        <ol>
          <li v-for="(book, index) in reader.collectionBooks" :key="book.id">
            <button
              type="button"
              class="md-drawer-list-item"
              :class="{ 'is-active': book.id === reader.currentBook?.id }"
              :aria-current="book.id === reader.currentBook?.id ? 'true' : undefined"
              :aria-label="t('打开书库书本：{0}{1}', { 0: book.title, 1: book.id === reader.currentBook?.id ? t('，正在阅读') : '' })"
              :disabled="reader.openingBook"
              :title="book.title"
              @click="openBook(book.id)"
            >
              <span class="md-drawer-item-index" aria-hidden="true">{{ String(index + 1).padStart(2, '0') }}</span>
              <span class="md-drawer-item-label">{{ book.title }}</span>
              <MdIcon v-if="book.id === reader.currentBook?.id" class="reader-toc-current" name="auto_stories" :size="18" />
            </button>
          </li>
        </ol>
      </nav>
    </section>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useThemeStore } from '../stores/theme.ts';
import { useUiStore } from '../stores/ui.ts';
import MobileBottomSheet from './MobileBottomSheet.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdIcon from './MdIcon.vue';
import M3Shape from './M3Shape.vue';
import TocTreeList from './TocTreeList.vue';
import {
  buildTocTree,
  collectActiveAncestorIds,
  computeDefaultCollapsedIds,
  flattenVisibleTocRows,
  type TocFlatInputItem,
  type TocVisibleRow
} from '../services/tocTree.ts';
import { formatBookmarkTime, type BookBookmark } from '../services/bookmarks.ts';
import { resolveFontStack } from '../services/readerLayout.ts';
import type { ChmOutlineEntry, EpubOutlineEntry, PdfOutlineEntry, ReaderPage } from '../types.ts';
import { useI18n } from '../composables/useI18n.ts';

type TocPayload =
  | { kind: 'pdf'; entry: PdfOutlineEntry }
  | { kind: 'chm'; entry: ChmOutlineEntry }
  | { kind: 'epub'; entry: EpubOutlineEntry }
  | { kind: 'group'; index: number };

const { t } = useI18n();

const VIRTUAL_THRESHOLD = 400;
const VIRTUAL_ITEM_HEIGHT = 44;
const VIRTUAL_OVERSCAN = 12;
const MANGA_GRID_PADDING = 10;
const MANGA_CELL_HEIGHT = 44;
const MANGA_CELL_GAP = 6;
const MANGA_ROW_STRIDE = MANGA_CELL_HEIGHT + MANGA_CELL_GAP;
const MANGA_ROW_OVERSCAN = 4;

const reader = useReaderStore();
const theme = useThemeStore();
const ui = useUiStore();
const tocOpen = computed(() => ui.tocOpen);
const sheet = useTemplateRef<InstanceType<typeof MobileBottomSheet>>('sheet');
const bookListRef = shallowRef<HTMLElement | null>(null);
const tocTreeRef = shallowRef<{ el: HTMLElement | null } | null>(null);
const virtualScrollTop = ref(0);
const virtualViewportHeight = ref(600);
const activeTab = ref('book');
const mangaGrid = useTemplateRef<HTMLElement>('mangaGrid');
const mangaColumns = ref(5);
const mangaGridTop = ref(0);
const mangaFocusIndex = ref(-1);
const bookmarkQuery = ref('');
const collapsedIds = shallowRef<Set<string>>(new Set());
let initializedTreeKey = '';

const tabs = computed(() => [
  { value: 'book', label: '目录' },
  { value: 'bookmarks', label: '书签' },
  ...(reader.currentCollection ? [{ value: 'collection', label: '书库' }] : [])
]);

const bookmarks = computed<BookBookmark[]>(() => (
  Array.isArray(reader.currentBookmarks) ? reader.currentBookmarks : []
));

const bookmarkPaperClass = computed(() => {
  if (theme.readerSurfaceMode === 'parchment') return 'is-paper-parchment';
  if (theme.readerSurfaceMode === 'green') return 'is-paper-green';
  if (theme.readerSurfaceMode === 'blue') return 'is-paper-blue';
  return 'is-paper-settings';
});

const bookmarkPreviewMode = computed(() => (
  theme.readerSurfaceMode === 'settings' ? theme.effectiveSurfaceMode : 'light'
));

const bookmarkPreviewBlack = computed(() => (
  theme.readerSurfaceMode === 'settings' && theme.effectiveSurfaceMode === 'dark' && theme.pureBlackMode
    ? 'pure'
    : undefined
));

const bookmarkFontStack = computed(() => (
  resolveFontStack(reader.layoutConfig?.fontFamily, reader.layoutConfig?.latinFontFamily)
));

const filteredBookmarks = computed(() => {
  const query = bookmarkQuery.value.trim().toLowerCase();
  if (!query) return bookmarks.value;
  return bookmarks.value.filter(item => (
    item.chapterTitle.toLowerCase().includes(query)
    || item.excerpt.toLowerCase().includes(query)
    || String(item.pageNumber).includes(query)
  ));
});

const isManga = computed(() => reader.currentBook?.type === 'manga' || reader.currentBook?.format === 'pdf');

// PDF 自带书签优先作为目录；没有书签时仍回落到页码网格
const pdfOutline = computed(() => {
  void reader.pdfOutlineRevision;
  if (reader.currentBook?.format !== 'pdf') return [];
  return (reader.currentBook.outline || []).filter(entry => entry.page != null);
});

const chmOutline = computed(() => {
  const list = reader.currentBook?.chmOutline;
  return Array.isArray(list) && list.length ? list : [];
});

const epubOutline = computed(() => {
  if (reader.currentBook?.format !== 'epub' || isManga.value) return [];
  const list = reader.currentBook?.epubOutline;
  return Array.isArray(list) && list.length ? list : [];
});

// EPUB 漫画自带目录：解析时已换算成页序，仅按当前页高亮所属章节
const mangaToc = computed(() => {
  if (reader.currentBook?.format !== 'epub' || !isManga.value) return [];
  const list = reader.currentBook?.toc;
  return Array.isArray(list) ? list.filter(entry => Number.isInteger(entry?.pageIndex)) : [];
});

const currentMangaEntryIndex = computed(() => {
  let current = -1;
  mangaToc.value.forEach((entry, index) => {
    if (entry.pageIndex <= reader.currentIndex) current = index;
  });
  return current;
});

const hasTreeToc = computed(() => !isManga.value || pdfOutline.value.length > 0 || chmOutline.value.length > 0);

const mangaPageCount = computed(() => reader.activePages.length);
const largeMangaGrid = computed(() => isManga.value && !pdfOutline.value.length && !chmOutline.value.length && !mangaToc.value.length
  && mangaPageCount.value > VIRTUAL_THRESHOLD);
const mangaVisibleRow = computed(() => Math.max(0, Math.floor((virtualScrollTop.value - mangaGridTop.value) / MANGA_ROW_STRIDE)));
const mangaRange = computed(() => {
  const total = mangaPageCount.value;
  if (!largeMangaGrid.value) return { start: 0, end: total, topSpacer: 0, bottomSpacer: 0 };
  const cols = mangaColumns.value;
  const rows = Math.ceil(total / cols);
  const first = Math.min(rows - 1, mangaVisibleRow.value);
  const startRow = Math.max(0, first - MANGA_ROW_OVERSCAN);
  const endRow = Math.min(rows, first + Math.ceil(virtualViewportHeight.value / MANGA_ROW_STRIDE) + MANGA_ROW_OVERSCAN + 1);
  return {
    start: startRow * cols,
    end: Math.min(total, endRow * cols),
    topSpacer: startRow * MANGA_ROW_STRIDE,
    bottomSpacer: (rows - endRow) * MANGA_ROW_STRIDE
  };
});

const mangaTabIndex = computed(() => {
  const index = mangaFocusIndex.value < 0 ? reader.currentIndex : mangaFocusIndex.value;
  const { start, end } = mangaRange.value;
  return index >= start && index < end ? index : Math.min(end - 1, mangaVisibleRow.value * mangaColumns.value);
});

function syncMangaGridMetrics(body: HTMLElement, grid: HTMLElement) {
  const width = grid.clientWidth - MANGA_GRID_PADDING * 2;
  if (width <= 0) return;
  const maxColumns = window.innerWidth < 900 ? 5 : 6;
  mangaColumns.value = Math.min(maxColumns, Math.max(1, Math.floor((width + MANGA_CELL_GAP) / MANGA_ROW_STRIDE)));
  const inner = grid.querySelector<HTMLElement>('.reader-toc-pages-inner');
  const anchorTop = inner
    ? inner.getBoundingClientRect().top
    : grid.getBoundingClientRect().top + MANGA_GRID_PADDING;
  mangaGridTop.value = Math.max(0, body.scrollTop + anchorTop - body.getBoundingClientRect().top);
}

function tocViewportHeight(body: HTMLElement) {
  return Math.min(body.clientHeight || virtualViewportHeight.value, window.innerHeight);
}

function scrollMangaPageIntoView(index: number, center = false) {
  const body = sheet.value?.body;
  if (!body) return;
  const top = mangaGridTop.value + Math.floor(index / mangaColumns.value) * MANGA_ROW_STRIDE;
  const height = tocViewportHeight(body);
  const topInset = parseFloat(getComputedStyle(body).paddingTop) || 0;
  const visibleHeight = Math.max(MANGA_CELL_HEIGHT, height - topInset);
  if (center) body.scrollTop = Math.max(0, top - topInset - (visibleHeight - MANGA_CELL_HEIGHT) / 2);
  else if (top < body.scrollTop + topInset) body.scrollTop = Math.max(0, top - topInset);
  else if (top + MANGA_CELL_HEIGHT > body.scrollTop + height) body.scrollTop = top + MANGA_CELL_HEIGHT - height;
  virtualScrollTop.value = body.scrollTop;
  virtualViewportHeight.value = height;
}

watch(mangaRange, ({ start, end }) => {
  const focused = document.activeElement as HTMLElement | null;
  if (!focused || !mangaGrid.value?.contains(focused)) return;
  const index = Number(focused.dataset.pageNumber) - 1;
  if (index < start || index >= end) mangaGrid.value.focus({ preventScroll: true });
});

async function onMangaGridKeydown(event: KeyboardEvent) {
  if (!largeMangaGrid.value || event.altKey || event.metaKey || event.ctrlKey) return;
  const index = Number((event.target as HTMLElement).dataset.pageNumber) - 1;
  const from = Number.isFinite(index) ? index : mangaTabIndex.value;
  const columns = mangaColumns.value;
  let target: number;
  switch (event.key) {
    case 'ArrowLeft': target = from - 1; break;
    case 'ArrowRight': target = from + 1; break;
    case 'ArrowUp': target = from - columns; break;
    case 'ArrowDown': target = from + columns; break;
    case 'Home': target = 0; break;
    case 'End': target = mangaPageCount.value - 1; break;
    default: return;
  }
  event.preventDefault();
  target = Math.max(0, Math.min(mangaPageCount.value - 1, target));
  scrollMangaPageIntoView(target);
  mangaFocusIndex.value = target;
  await nextTick();
  if (tocOpen.value) mangaGrid.value?.querySelector<HTMLButtonElement>(`[data-page-number="${target + 1}"]`)?.focus({ preventScroll: true });
}


const currentPdfEntryIndex = computed(() => {
  const page = reader.currentIndex + 1;
  let current = -1;
  pdfOutline.value.forEach((entry, index) => {
    if (entry.page != null && entry.page <= page) current = index;
  });
  return current;
});

function resolveOutlineActiveIndex(entries: Array<{ chapterIndex: number | null; fragment?: string }>) {
  if (!entries.length) return -1;
  const currentPage = reader.activePages[reader.currentIndex];
  const currentChapter = currentPage?.chapterIndex;
  if (typeof currentChapter !== 'number') return -1;
  const anchors = Array.isArray(currentPage?.anchorIds) ? currentPage.anchorIds : [];
  if (anchors.length > 0) {
    const anchorMatch = entries.findIndex(
      entry => entry.chapterIndex === currentChapter && !!entry.fragment && anchors.includes(entry.fragment)
    );
    if (anchorMatch >= 0) return anchorMatch;
  }
  const exact = entries.findIndex(entry => entry.chapterIndex === currentChapter);
  if (exact >= 0) return exact;
  let fallback = -1;
  for (let i = 0; i < entries.length; i++) {
    const idx = entries[i].chapterIndex;
    if (idx != null && idx <= currentChapter) fallback = i;
  }
  return fallback;
}

const currentChmEntryIndex = computed(() => resolveOutlineActiveIndex(chmOutline.value));
const currentEpubEntryIndex = computed(() => resolveOutlineActiveIndex(epubOutline.value));

// 小说分页后同一章节可能跨多页，这里按 chapterIndex 聚合成目录条目（隐藏超长章内部自动分段）
const groups = computed(() => {
  if (!reader.currentBook || isManga.value || chmOutline.value.length || epubOutline.value.length) return [];
  const bookChapters = reader.currentBook.chapters || [];
  const list: Array<{ key: number; title: string; index: number; end: number }> = [];
  let currentGroup: { key: number; title: string; index: number; end: number } | null = null;
  let prevChapterIndex = -1;
  reader.activePages.forEach((page: ReaderPage, idx) => {
    const key = page.chapterIndex != null ? page.chapterIndex : 0;
    const prevChapter = prevChapterIndex >= 0 ? bookChapters[prevChapterIndex] : undefined;
    const currChapter = bookChapters[key];
    const isContinuation = currChapter?.splitContinuation === true
      || (prevChapter?.sourceChapterIndex !== undefined
        && currChapter?.sourceChapterIndex !== undefined
        && currChapter.sourceChapterIndex === prevChapter.sourceChapterIndex);
    if (!currentGroup || (key !== prevChapterIndex && !isContinuation)) {
      currentGroup = {
        key,
        title: page.title || t('第 {0} 章', { 0: key + 1 }),
        index: idx,
        end: idx
      };
      list.push(currentGroup);
    }
    currentGroup.end = idx;
    prevChapterIndex = key;
  });
  return list;
});

function isCurrentChapter(group: { index: number; end: number }) {
  return reader.currentIndex >= group.index && reader.currentIndex <= group.end;
}

const tocAriaLabel = computed(() => {
  if (pdfOutline.value.length) return t('PDF 书签目录');
  if (chmOutline.value.length) return t('CHM 目录');
  return t('章节目录');
});

const tocTreeItems = computed<TocFlatInputItem<TocPayload>[]>(() => {
  if (pdfOutline.value.length) {
    return pdfOutline.value.map((entry, idx) => ({
      id: `pdf-${idx}`,
      title: entry.title,
      depth: entry.depth,
      isActive: idx === currentPdfEntryIndex.value,
      payload: { kind: 'pdf', entry }
    }));
  }
  if (chmOutline.value.length) {
    return chmOutline.value.map((entry, idx) => ({
      id: `chm-${idx}`,
      title: entry.title,
      depth: entry.depth,
      disabled: entry.chapterIndex == null,
      isActive: idx === currentChmEntryIndex.value,
      payload: { kind: 'chm', entry }
    }));
  }
  if (epubOutline.value.length) {
    return epubOutline.value.map((entry, idx) => ({
      id: `epub-${idx}`,
      title: entry.title,
      depth: entry.depth,
      disabled: entry.chapterIndex == null,
      isActive: idx === currentEpubEntryIndex.value,
      payload: { kind: 'epub', entry }
    }));
  }
  if (!isManga.value) {
    return groups.value.map(group => ({
      id: `group-${group.key}`,
      title: group.title,
      depth: 0,
      isActive: isCurrentChapter(group),
      payload: { kind: 'group', index: group.index }
    }));
  }
  return [];
});

const tocTreeRoots = computed(() => buildTocTree(tocTreeItems.value));

const tocTreeSourceKey = computed(() => {
  const id = reader.currentBook?.id || '';
  if (pdfOutline.value.length) return `${id}:pdf:${pdfOutline.value.length}`;
  if (chmOutline.value.length) return `${id}:chm:${chmOutline.value.length}`;
  if (epubOutline.value.length) return `${id}:epub:${epubOutline.value.length}`;
  return `${id}:group:${groups.value.length}`;
});

function ensureTreeInitialized(forceReset = false) {
  const key = tocTreeSourceKey.value;
  if (forceReset || initializedTreeKey !== key) {
    initializedTreeKey = key;
    collapsedIds.value = computeDefaultCollapsedIds(tocTreeRoots.value, { expandActivePath: true });
    return;
  }
  // 再次打开目录时，确保当前阅读章节的所有祖先分支都处于展开状态
  const activeAncestors = collectActiveAncestorIds(tocTreeRoots.value);
  if (activeAncestors.size === 0) return;
  let changed = false;
  const next = new Set(collapsedIds.value);
  for (const ancestorId of activeAncestors) {
    if (next.delete(ancestorId)) changed = true;
  }
  if (changed) collapsedIds.value = next;
}

function toggleTreeNode(nodeId: string) {
  const next = new Set(collapsedIds.value);
  if (next.has(nodeId)) next.delete(nodeId);
  else next.add(nodeId);
  collapsedIds.value = next;
}

const tocVisibleRows = computed(() => flattenVisibleTocRows(tocTreeRoots.value, collapsedIds.value));

const isVirtualized = computed(() => tocVisibleRows.value.length > VIRTUAL_THRESHOLD);

const activeVirtualIndex = computed(() => tocVisibleRows.value.findIndex(row => row.kind === 'node' && row.isActive));

function getBookTreeOffset() {
  const treeEl = tocTreeRef.value?.el;
  if (treeEl) return Math.max(0, treeEl.offsetTop);
  return bookListRef.value ? Math.max(0, bookListRef.value.offsetTop + 8) : 0;
}

const virtualRange = computed(() => {
  const total = tocVisibleRows.value.length;
  if (total <= VIRTUAL_THRESHOLD) {
    return { start: 0, end: total, topSpacer: 0, bottomSpacer: 0 };
  }
  const listOffset = getBookTreeOffset();
  const viewportH = virtualViewportHeight.value > 0 ? virtualViewportHeight.value : 600;
  const relTop = Math.max(0, virtualScrollTop.value - listOffset);
  const start = Math.max(0, Math.floor(relTop / VIRTUAL_ITEM_HEIGHT) - VIRTUAL_OVERSCAN);
  const visibleCount = Math.ceil(viewportH / VIRTUAL_ITEM_HEIGHT);
  const end = Math.min(total, start + visibleCount + VIRTUAL_OVERSCAN * 2);
  return {
    start,
    end,
    topSpacer: start * VIRTUAL_ITEM_HEIGHT,
    bottomSpacer: (total - end) * VIRTUAL_ITEM_HEIGHT
  };
});

const visibleTocRows = computed(() => (
  isVirtualized.value
    ? tocVisibleRows.value.slice(virtualRange.value.start, virtualRange.value.end)
    : tocVisibleRows.value
));

const tocSubtitle = computed(() => {
  const pages = reader.activePages.length;
  if (pdfOutline.value.length) return t('{0} 条目录 · {1} 页', { 0: pdfOutline.value.length, 1: pages });
  if (chmOutline.value.length) return t('{0} 条目录 · {1} 页', { 0: chmOutline.value.length, 1: pages });
  if (epubOutline.value.length) return t('{0} 条目录 · {1} 页', { 0: epubOutline.value.length, 1: pages });
  if (mangaToc.value.length) return t('{0} 章 · {1} 页', { 0: mangaToc.value.length, 1: pages });
  if (isManga.value) return t('{0} 页', { 0: pages });
  return t('{0} 章 · {1} 页', { 0: groups.value.length, 1: pages });
});

watch([() => sheet.value?.body, mangaGrid], ([body, grid], _prev, onCleanup) => {
  if (!body) return;
  const syncScrollMetrics = () => {
    virtualScrollTop.value = body.scrollTop;
    if (body.clientHeight > 0) virtualViewportHeight.value = tocViewportHeight(body);
  };
  syncScrollMetrics();
  body.addEventListener('scroll', syncScrollMetrics, { passive: true });
  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(async () => {
      const columns = mangaColumns.value;
      const index = mangaVisibleRow.value * columns;
      if (grid && largeMangaGrid.value && activeTab.value === 'book') {
        syncMangaGridMetrics(body, grid);
        if (mangaColumns.value !== columns) {
          await nextTick();
          if (!tocOpen.value || sheet.value?.body !== body || activeTab.value !== 'book') return;
          scrollMangaPageIntoView(index);
        }
      }
      syncScrollMetrics();
    });
    observer.observe(body);
  }
  onCleanup(() => {
    body.removeEventListener('scroll', syncScrollMetrics);
    observer?.disconnect();
  });
}, { immediate: true });

// 打开目录时把当前章 / 当前页滚到可视区中间，省去手动翻找
async function scrollCurrentIntoView() {
  const body = sheet.value?.body;
  if (!body) return;
  if (activeTab.value === 'book' && largeMangaGrid.value && mangaGrid.value) {
    syncMangaGridMetrics(body, mangaGrid.value);
    await nextTick();
    if (!tocOpen.value || sheet.value?.body !== body || activeTab.value !== 'book') return;
    scrollMangaPageIntoView(reader.currentIndex, true);
    return;
  }
  const topInset = parseFloat(getComputedStyle(body).paddingTop) || 0;
  if (activeTab.value === 'book' && isVirtualized.value) {
    const activeIdx = activeVirtualIndex.value;
    if (activeIdx < 0) return;
    const listOffset = getBookTreeOffset();
    const viewportH = tocViewportHeight(body);
    const visibleHeight = Math.max(VIRTUAL_ITEM_HEIGHT, viewportH - topInset);
    const targetTop = listOffset + activeIdx * VIRTUAL_ITEM_HEIGHT - topInset - (visibleHeight - VIRTUAL_ITEM_HEIGHT) / 2;
    body.scrollTop = Math.max(0, targetTop);
    virtualScrollTop.value = body.scrollTop;
    virtualViewportHeight.value = viewportH;
    return;
  }
  const active = body.querySelector<HTMLElement>(`#reader-toc-panel-${activeTab.value} [aria-current]`);
  if (!active) return;
  const bodyRect = body.getBoundingClientRect();
  const activeRect = active.getBoundingClientRect();
  const visibleHeight = Math.max(activeRect.height, bodyRect.height - topInset);
  const offset = body.scrollTop + activeRect.top - (bodyRect.top + topInset) - (visibleHeight - activeRect.height) / 2;
  body.scrollTop = Math.max(0, offset);
}

watch(tocOpen, open => {
  if (open) {
    activeTab.value = 'book';
    mangaFocusIndex.value = -1;
    bookmarkQuery.value = '';
    ensureTreeInitialized();
    if (reader.currentBook?.format === 'pdf') {
      void reader.ensurePdfOutlineLoaded?.();
    }
  }
});

watch(tocTreeSourceKey, async (next, prev) => {
  if (next !== prev) {
    ensureTreeInitialized(true);
    if (tocOpen.value && activeTab.value === 'book') {
      await nextTick();
      scrollCurrentIntoView();
    }
  }
});

watch(activeTab, async () => {
  if (!ui.tocOpen) return;
  await nextTick();
  const body = sheet.value?.body;
  if (body) {
    body.scrollTop = 0;
    virtualScrollTop.value = 0;
  }
  scrollCurrentIntoView();
});

watch(() => reader.currentCollection?.id, id => {
  if (!id && activeTab.value === 'collection') activeTab.value = 'book';
});

function jumpTo(index: number) {
  reader.jumpToPage(index);
  ui.closeToc();
}

function jumpToOutline(entry: ChmOutlineEntry | EpubOutlineEntry) {
  if (entry.chapterIndex == null) return;
  if (typeof reader.jumpToOutlineEntry === 'function') {
    void reader.jumpToOutlineEntry(entry.chapterIndex, entry.fragment);
  } else {
    reader.jumpToPage(entry.chapterIndex, entry.fragment);
  }
}

function onSelectTocRow(row: TocVisibleRow<TocPayload>) {
  const payload = row.payload;
  if (payload.kind === 'pdf') {
    reader.jumpToPage((payload.entry.page || 1) - 1);
  } else if (payload.kind === 'chm' || payload.kind === 'epub') {
    jumpToOutline(payload.entry);
  } else if (payload.kind === 'group') {
    reader.jumpToPage(payload.index);
  }
}

async function openBook(id: string) {
  if (id === reader.currentBook?.id || await reader.openCollectionBook(id)) ui.closeToc();
}

async function jumpToBookmarkItem(bookmark: BookBookmark) {
  if (typeof reader.jumpToBookmark === 'function') {
    await reader.jumpToBookmark(bookmark);
  } else {
    reader.jumpToPage(bookmark.pageIndex);
  }
  ui.closeToc();
}

function removeBookmarkItem(id: string) {
  reader.removeBookmark?.(id);
}
</script>

<style scoped>
:global(#reader-toc-drawer.md-mobile-sheet) {
  border-radius: 24px 24px 0 0;
}
:global(#reader-toc-drawer .mobile-sheet-drag-zone.is-prominent) {
  height: 18px;
}
:global(#reader-toc-drawer .has-inline-tabs) {
  flex-wrap: wrap;
  min-height: 68px;
  gap: 10px;
  padding: 14px 16px;
}
:global(#reader-toc-drawer .has-inline-tabs .md-drawer-title) { font-size: 17px; }
:global(#reader-toc-drawer .has-inline-tabs .md-icon-button) { position: relative; width: 36px; height: 36px; }
:global(#reader-toc-drawer .has-inline-tabs .md-icon-button::after) {
  position: absolute;
  inset: -4px;
  content: '';
}
:global(#reader-toc-drawer .has-inline-tabs .md-icon-button .md3-icon) { width: 18px; height: 18px; font-size: 18px; }
:global(#reader-toc-drawer .md-drawer-heading) { flex-basis: auto; }
@media (min-width: 900px) {
  :global(#reader-toc-drawer.is-side-left .has-inline-tabs) {
    padding: 14px 16px 14px 20px;
    transition: padding-inline-start 260ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  :global(html[data-window-controls="left"]:not(.native-fullscreen) #reader-toc-drawer.is-side-left .has-inline-tabs) {
    padding: 14px 16px 14px 84px;
  }
}
.reader-toc-tabs { max-width: 100%; margin-inline-start: auto; border-radius: 999px; }
.reader-toc-tabs :deep(.md-segmented-options),
.reader-toc-tabs :deep(.md-segmented-labels) {
  grid-template-columns: repeat(var(--md-segment-count), minmax(46px, 1fr));
}
.reader-toc-tabs :deep(.md-segmented-option) {
  min-height: 32px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
}
:global(.md-mobile-sheet-body.reader-toc-scroll:last-child) {
  padding-inline: 16px;
  padding-bottom: max(20px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
}
.reader-toc-root-wrap {
  position: relative;
  --toc-rail-step: 20px;
  --toc-rail-width: 1.5px;
  --toc-rail-color: color-mix(in oklab, var(--md-outline-variant) 78%, transparent);
}
.reader-toc-root-wrap.has-tree-stem {
  padding-bottom: 10px;
}
.reader-toc-root-wrap.has-tree-stem::after {
  content: '';
  position: absolute;
  left: calc(2px + var(--toc-rail-step) / 2 - var(--toc-rail-width) / 2);
  bottom: 0;
  width: var(--toc-rail-width);
  height: 14px;
  background: var(--toc-rail-color);
  pointer-events: none;
  z-index: 0;
}
.reader-toc-summary {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 16px;
  background: color-mix(in oklab, var(--md-surface-low) 76%, var(--md-primary-container) 24%);
  color: var(--md-on-surface-variant);
  overflow: hidden;
}
.reader-toc-summary.is-collection-root {
  background: color-mix(in oklab, var(--md-surface-low) 76%, var(--md-secondary-container) 24%);
}
.reader-toc-summary.is-grid-header {
  margin-bottom: 10px;
}
.reader-toc-summary.is-list-header {
  margin-bottom: 8px;
}
[data-mode="dark"] .reader-toc-summary {
  background: color-mix(in oklab, var(--md-surface-container) 82%, var(--md-primary-container) 18%);
}
[data-mode="dark"] .reader-toc-summary.is-collection-root {
  background: color-mix(in oklab, var(--md-surface-container) 82%, var(--md-secondary-container) 18%);
}
.reader-toc-summary-badge {
  position: relative;
  z-index: 1;
  flex: none;
}
.reader-toc-summary-copy {
  position: relative;
  z-index: 1;
  min-width: 0;
  flex: 1;
}
.reader-toc-summary h3 {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: var(--md-on-surface);
  font-size: 13.5px;
  font-weight: 650;
  line-height: 1.38;
  overflow-wrap: anywhere;
}
.reader-toc-summary p {
  margin-top: 3px;
  color: var(--md-on-surface-variant);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
}
.reader-toc-card { border-radius: 20px; background: var(--md-surface); color: var(--md-on-surface); }
.reader-toc-list { padding: 6px; }
.reader-toc-list .md-drawer-list-item { min-height: 44px; gap: 10px; border-radius: 14px; padding: 9px 12px; font-size: 13px; }
.reader-toc-list .md-drawer-item-label { font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
.reader-toc-list .md-drawer-item-index { min-width: 20px; text-align: left; }
.reader-toc-list .is-active .md-drawer-item-label { font-weight: 600; }
.reader-toc-current { width: 16px; height: 16px; font-size: 16px; flex: none; }
.reader-toc-list button:disabled { opacity: 0.5; cursor: default; }
.reader-toc-list button:focus-visible,
.reader-toc-pages button:focus-visible { outline: 2px solid var(--md-primary); outline-offset: -2px; }
.reader-toc-pages { padding: 10px; overflow-anchor: none; }
.reader-toc-pages .md-toc-grid { gap: 6px; padding: 0; }
.reader-toc-pages .md-toc-page { min-width: 0; min-height: 40px; border-radius: 10px; }
.reader-toc-pages.is-virtual .md-toc-page { height: 44px; }
.reader-toc-empty { padding: 28px 16px; color: var(--md-on-surface-variant); font-size: 13px; text-align: center; }
.reader-toc-bookmarks { display: flex; flex-direction: column; gap: 10px; }
.reader-bookmark-search {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 0 12px 0 14px;
  border-radius: 999px;
  background: var(--md-surface);
  color: var(--md-on-surface-variant);
  transition: box-shadow 180ms ease;
}
.reader-bookmark-search:focus-within {
  box-shadow: inset 0 0 0 1.5px var(--md-primary);
}
.reader-bookmark-search-icon { flex: none; opacity: 0.78; }
.reader-bookmark-search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  font-size: 13px;
  line-height: 1.4;
  outline: none;
}
.reader-bookmark-search-input::placeholder { color: var(--md-on-surface-variant); opacity: 0.8; }
.reader-bookmark-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.reader-bookmark-search-clear {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 999px;
  color: var(--md-on-surface-variant);
  transition: background-color 150ms ease, color 150ms ease;
}
.reader-bookmark-search-clear:hover {
  background: color-mix(in oklab, var(--md-on-surface) 10%, transparent);
  color: var(--md-on-surface);
}
.reader-bookmark-list { display: flex; flex-direction: column; gap: 8px; }
.reader-bookmark-item {
  position: relative;
  padding: 0;
  overflow: hidden;
}
.reader-bookmark-jump {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  padding: 12px 13px 11px;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 160ms ease;
}
.reader-bookmark-jump:hover {
  background: color-mix(in oklab, var(--md-on-surface) 4.5%, transparent);
}
.reader-bookmark-jump:active {
  background: color-mix(in oklab, var(--md-on-surface) 8%, transparent);
}
.reader-bookmark-jump:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}
.reader-bookmark-head {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding-inline-end: 30px;
}
.reader-bookmark-icon {
  flex: none;
  color: var(--md-primary);
}
.reader-bookmark-chapter-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 650;
  line-height: 1.35;
}
.reader-bookmark-paper {
  --preview-paper: var(--md-surface-low);
  --preview-ink: var(--md-on-surface);
  --preview-rule: color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  display: block;
  padding: 9px 12px;
  border: 1px solid var(--preview-rule);
  border-radius: 11px;
  background: var(--preview-paper);
  color: var(--preview-ink);
  transition: background-color 220ms ease, color 220ms ease, border-color 220ms ease;
}
html[data-surface-material="frosted"] .reader-bookmark-paper.is-paper-settings {
  --preview-paper: color-mix(in oklab, var(--md-on-surface) 4.5%, transparent);
  --preview-rule: var(--md-glass-outline, color-mix(in oklab, var(--md-outline-variant) 34%, transparent));
}
.reader-bookmark-paper.is-paper-settings[data-mode="dark"][data-black="pure"] {
  --preview-paper: var(--md-canvas-black);
}
.reader-bookmark-paper.is-paper-parchment {
  --preview-paper: var(--md-parchment-paper);
  --preview-ink: var(--md-parchment-ink);
  --preview-rule: color-mix(in oklab, var(--md-parchment-rule) 52%, transparent);
}
.reader-bookmark-paper.is-paper-green {
  --preview-paper: var(--md-reader-green-paper);
  --preview-ink: var(--md-reader-green-ink);
  --preview-rule: color-mix(in oklab, var(--md-reader-green-rule) 52%, transparent);
}
.reader-bookmark-paper.is-paper-blue {
  --preview-paper: var(--md-reader-blue-paper);
  --preview-ink: var(--md-reader-blue-ink);
  --preview-rule: color-mix(in oklab, var(--md-reader-blue-rule) 52%, transparent);
}
.reader-bookmark-excerpt {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  font-size: 12.5px;
  line-height: 1.58;
  letter-spacing: 0.01em;
  text-indent: 2em;
  overflow-wrap: anywhere;
}
.reader-bookmark-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
}
.reader-bookmark-meta-text {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  opacity: 0.85;
}
.reader-bookmark-dot {
  opacity: 0.6;
}
.reader-bookmark-chevron {
  flex: none;
  color: var(--md-on-surface-variant);
  opacity: 0.45;
  transition: opacity 160ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1), color 160ms ease;
}
.reader-bookmark-delete {
  position: absolute;
  top: 7px;
  right: 7px;
  z-index: 2;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--md-on-surface-variant);
  opacity: 0.68;
  cursor: pointer;
  transition: background-color 160ms ease, color 160ms ease, opacity 160ms ease;
}
@media (hover: hover) and (pointer: fine) {
  .reader-bookmark-delete {
    opacity: 0;
  }
  .reader-bookmark-item:hover .reader-bookmark-delete,
  .reader-bookmark-item:focus-within .reader-bookmark-delete {
    opacity: 0.72;
  }
  .reader-bookmark-chevron {
    opacity: 0;
    transform: translateX(-2px);
  }
  .reader-bookmark-jump:hover .reader-bookmark-chevron,
  .reader-bookmark-jump:focus-visible .reader-bookmark-chevron {
    opacity: 0.82;
    transform: translateX(1px);
    color: var(--md-primary);
  }
}
.reader-bookmark-delete:hover {
  background: color-mix(in oklab, var(--md-error) 12%, transparent);
  color: var(--md-error);
  opacity: 1;
}
.reader-bookmark-delete:focus-visible,
.reader-bookmark-search-clear:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
  opacity: 1;
}
.reader-bookmark-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 40px 16px;
  text-align: center;
}
.reader-bookmark-empty-title {
  color: var(--md-on-surface);
  font-size: 14px;
  font-weight: 600;
}
.reader-bookmark-empty-hint {
  color: var(--md-on-surface-variant);
  font-size: 12.5px;
  line-height: 1.45;
}
@media (max-width: 899px) {
  :global(#reader-toc-drawer .has-inline-tabs) {
    min-height: 52px;
    gap: 8px;
    padding: 4px 14px 10px;
  }
  :global(#reader-toc-drawer .has-inline-tabs .md-drawer-title) { font-size: 16px; }
  :global(#reader-toc-drawer .has-inline-tabs .md-icon-button) { width: 34px; height: 34px; }
  :global(#reader-toc-drawer .has-inline-tabs .md-icon-button .md3-icon) { width: 17px; height: 17px; font-size: 17px; }
  .reader-toc-tabs :deep(.md-segmented-options),
  .reader-toc-tabs :deep(.md-segmented-labels) {
    grid-template-columns: repeat(var(--md-segment-count), minmax(42px, 1fr));
  }
  .reader-toc-tabs :deep(.md-segmented-option) {
    min-height: 30px;
    padding: 4px 8px;
  }
  :global(.md-mobile-sheet-body.reader-toc-scroll:last-child) {
    padding-inline: 14px;
    padding-bottom: max(20px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
  .reader-toc-root-wrap { --toc-rail-step: 18px; }
  .reader-toc-summary { gap: 9px; padding: 9px 11px; border-radius: 14px; }
  .reader-toc-summary h3 { font-size: 13px; }
  .reader-toc-summary p { font-size: 11px; }
  .reader-toc-card { border-radius: 18px; }
  .reader-toc-list .md-drawer-list-item { border-radius: 12px; }
  .reader-toc-bookmarks { gap: 8px; }
  .reader-bookmark-search { min-height: 38px; padding: 0 10px 0 12px; }
  .reader-bookmark-search-input { font-size: 12.5px; }
  .reader-bookmark-list { gap: 7px; }
  .reader-bookmark-jump { padding: 10px 11px 10px; gap: 7px; }
  .reader-bookmark-head { padding-inline-end: 28px; }
  .reader-bookmark-chapter-text { font-size: 12.5px; }
  .reader-bookmark-paper { padding: 8px 11px; border-radius: 10px; }
  .reader-bookmark-excerpt { font-size: 12px; line-height: 1.54; }
  .reader-bookmark-delete { top: 5px; right: 6px; }
  .reader-bookmark-empty { padding: 30px 14px; }
}
@media (prefers-reduced-motion: reduce) {
  :global(#reader-toc-drawer.is-side-left .has-inline-tabs),
  .reader-toc-list button,
  .reader-toc-pages button,
  .reader-bookmark-jump,
  .reader-bookmark-delete,
  .reader-bookmark-chevron { transition: none; transform: none; }
}
</style>
