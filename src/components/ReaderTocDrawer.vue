<template>
  <MobileBottomSheet
    ref="sheet"
    reader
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
        v-if="reader.currentCollection"
        class="reader-toc-tabs"
        data-sheet-no-drag
        :model-value="activeTab"
        :options="tabs"
        tab-id-prefix="reader-toc"
        :aria-label="t('目录分类')"
        @update:model-value="activeTab = String($event)"
      />
      <form v-if="largeMangaGrid" v-show="activeTab === 'book'" class="reader-toc-jump" data-sheet-no-drag @submit.prevent="jumpToPageNumber">
        <input
          v-model="jumpPageNumber"
          class="md-mobile-sheet-field"
          type="number"
          inputmode="numeric"
          enterkeyhint="go"
          required
          min="1"
          :max="mangaPageCount"
          :placeholder="t('页码')"
          :aria-label="t('页码')"
        />
        <button type="submit" class="md-toc-page" :aria-label="t('跳转页码')" :title="t('跳转页码')">
          <MdIcon name="arrow_forward" :size="18" />
        </button>
      </form>
    </template>

    <section
      v-show="activeTab === 'book'"
      id="reader-toc-panel-book"
      class="md-drawer-tab-panel"
      :role="reader.currentCollection ? 'tabpanel' : undefined"
      :aria-labelledby="reader.currentCollection ? 'reader-toc-tab-book' : 'reader-toc-title'"
    >
      <div class="reader-toc-summary">
        <MdIcon :name="hasTreeToc ? 'toc' : 'auto_stories'" :size="18" />
        <div><h3 :title="reader.currentBook?.title">{{ reader.currentBook?.title }}</h3><p>{{ tocSubtitle }}</p></div>
      </div>

      <nav
        v-if="!isManga || pdfOutline.length || chmOutline.length"
        ref="bookListRef"
        class="reader-toc-card reader-toc-list"
        :aria-label="tocAriaLabel"
      >
        <TocTreeList
          v-if="tocVisibleRows.length > 0"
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
        v-else
        ref="mangaGrid"
        class="reader-toc-card reader-toc-pages"
        :class="{ 'is-virtual': largeMangaGrid }"
        :aria-label="t('漫画页码')"
        tabindex="-1"
        @keydown="onMangaGridKeydown"
      >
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
      </nav>
    </section>

    <section
      v-if="reader.currentCollection"
      v-show="activeTab === 'collection'"
      id="reader-toc-panel-collection"
      class="md-drawer-tab-panel"
      role="tabpanel"
      aria-labelledby="reader-toc-tab-collection"
    >
      <div class="reader-toc-summary">
        <MdIcon name="collections_bookmark" :size="18" />
        <div><h3 :title="reader.currentCollection.title">{{ reader.currentCollection.title }}</h3><p>{{ t('{0} 本 · 按书库顺序阅读', { 0: reader.collectionBooks.length }) }}</p></div>
      </div>
      <nav class="reader-toc-card reader-toc-list" :aria-label="t('本书库书本顺序')">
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
import { useUiStore } from '../stores/ui.ts';
import MobileBottomSheet from './MobileBottomSheet.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdIcon from './MdIcon.vue';
import TocTreeList from './TocTreeList.vue';
import {
  buildTocTree,
  collectActiveAncestorIds,
  computeDefaultCollapsedIds,
  flattenVisibleTocRows,
  type TocFlatInputItem,
  type TocVisibleRow
} from '../services/tocTree.ts';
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
const ui = useUiStore();
const tocOpen = computed(() => ui.tocOpen);
const sheet = useTemplateRef<InstanceType<typeof MobileBottomSheet>>('sheet');
const bookListRef = shallowRef<HTMLElement | null>(null);
const virtualScrollTop = ref(0);
const virtualViewportHeight = ref(600);
const activeTab = ref('book');
const mangaGrid = useTemplateRef<HTMLElement>('mangaGrid');
const mangaColumns = ref(5);
const mangaGridTop = ref(0);
const mangaFocusIndex = ref(-1);
const jumpPageNumber = ref<string | number>('');
const collapsedIds = shallowRef<Set<string>>(new Set());
let initializedTreeKey = '';

const tabs = [
  { value: 'book', label: '目录' },
  { value: 'collection', label: '书库' }
];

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

const hasTreeToc = computed(() => !isManga.value || pdfOutline.value.length > 0 || chmOutline.value.length > 0);

const mangaPageCount = computed(() => reader.activePages.length);
const largeMangaGrid = computed(() => isManga.value && !pdfOutline.value.length && !chmOutline.value.length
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
  mangaGridTop.value = Math.max(0, body.scrollTop + grid.getBoundingClientRect().top - body.getBoundingClientRect().top + MANGA_GRID_PADDING);
}

function tocViewportHeight(body: HTMLElement) {
  return Math.min(body.clientHeight || virtualViewportHeight.value, window.innerHeight);
}

function scrollMangaPageIntoView(index: number, center = false) {
  const body = sheet.value?.body;
  if (!body) return;
  const top = mangaGridTop.value + Math.floor(index / mangaColumns.value) * MANGA_ROW_STRIDE;
  const height = tocViewportHeight(body);
  if (center) body.scrollTop = Math.max(0, top - (height - MANGA_CELL_HEIGHT) / 2);
  else if (top < body.scrollTop) body.scrollTop = top;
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

function jumpToPageNumber() {
  const page = Number(jumpPageNumber.value);
  if (Number.isInteger(page) && page >= 1 && page <= mangaPageCount.value) jumpTo(page - 1);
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

const virtualRange = computed(() => {
  const total = tocVisibleRows.value.length;
  if (total <= VIRTUAL_THRESHOLD) {
    return { start: 0, end: total, topSpacer: 0, bottomSpacer: 0 };
  }
  const listOffset = bookListRef.value ? Math.max(0, bookListRef.value.offsetTop + 8) : 0;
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
  if (activeTab.value === 'book' && isVirtualized.value) {
    const activeIdx = activeVirtualIndex.value;
    if (activeIdx < 0) return;
    const listOffset = bookListRef.value ? Math.max(0, bookListRef.value.offsetTop + 8) : 0;
    const viewportH = tocViewportHeight(body);
    const targetTop = listOffset + activeIdx * VIRTUAL_ITEM_HEIGHT - (viewportH - VIRTUAL_ITEM_HEIGHT) / 2;
    body.scrollTop = Math.max(0, targetTop);
    virtualScrollTop.value = body.scrollTop;
    virtualViewportHeight.value = viewportH;
    return;
  }
  const active = body.querySelector<HTMLElement>(`#reader-toc-panel-${activeTab.value} [aria-current]`);
  if (!active) return;
  const bodyRect = body.getBoundingClientRect();
  const activeRect = active.getBoundingClientRect();
  const offset = body.scrollTop + activeRect.top - bodyRect.top - (bodyRect.height - activeRect.height) / 2;
  body.scrollTop = Math.max(0, offset);
}

watch(tocOpen, open => {
  if (open) {
    activeTab.value = 'book';
    mangaFocusIndex.value = -1;
    jumpPageNumber.value = '';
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
  if (!id) activeTab.value = 'book';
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
:global(#reader-toc-drawer .has-inline-tabs .md-icon-button svg) { width: 18px; height: 18px; }
:global(#reader-toc-drawer .md-drawer-heading) { flex-basis: auto; }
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
  padding: 0 16px max(20px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
}
.reader-toc-summary {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0 10px 12px;
  color: var(--md-on-surface-variant);
}
.reader-toc-summary > svg { width: 16px; height: 16px; flex: none; margin-top: 2px; }
.reader-toc-summary > div { min-width: 0; }
.reader-toc-summary h3 {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.reader-toc-summary p { margin-top: 3px; font-size: 11px; line-height: 1.5; }
.reader-toc-card { border-radius: 20px; background: var(--md-surface); color: var(--md-on-surface); }
.reader-toc-list { padding: 6px; }
.reader-toc-list .md-drawer-list-item { min-height: 44px; gap: 10px; border-radius: 14px; padding: 9px 12px; font-size: 13px; }
.reader-toc-list .md-drawer-item-label { font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
.reader-toc-list .md-drawer-item-index { min-width: 20px; text-align: left; }
.reader-toc-list .is-active .md-drawer-item-label { font-weight: 600; }
.reader-toc-current { width: 16px; height: 16px; flex: none; }
.reader-toc-list button:disabled { opacity: 0.5; cursor: default; }
.reader-toc-list button:focus-visible,
.reader-toc-pages button:focus-visible,
.reader-toc-jump button:focus-visible { outline: 2px solid var(--md-primary); outline-offset: -2px; }
.reader-toc-pages { padding: 10px; overflow-anchor: none; }
.reader-toc-pages .md-toc-grid { gap: 6px; padding: 0; }
.reader-toc-pages .md-toc-page { min-width: 0; min-height: 40px; border-radius: 10px; }
.reader-toc-pages.is-virtual .md-toc-page { height: 44px; }
.reader-toc-jump { display: flex; align-items: center; gap: 6px; margin-inline-start: auto; }
.reader-toc-jump input { width: 76px; height: 44px; padding: 0 8px; border-radius: 12px; }
.reader-toc-jump button { display: grid; place-items: center; width: 44px; min-height: 44px; }
.reader-toc-empty { padding: 28px 16px; color: var(--md-on-surface-variant); font-size: 13px; text-align: center; }
@media (max-width: 899px) {
  :global(#reader-toc-drawer .has-inline-tabs) {
    min-height: 52px;
    gap: 8px;
    padding: 4px 14px 10px;
  }
  :global(#reader-toc-drawer .has-inline-tabs .md-drawer-title) { font-size: 16px; }
  :global(#reader-toc-drawer .has-inline-tabs .md-icon-button) { width: 34px; height: 34px; }
  :global(#reader-toc-drawer .has-inline-tabs .md-icon-button svg) { width: 17px; height: 17px; }
  .reader-toc-tabs :deep(.md-segmented-options),
  .reader-toc-tabs :deep(.md-segmented-labels) {
    grid-template-columns: repeat(var(--md-segment-count), minmax(42px, 1fr));
  }
  .reader-toc-tabs :deep(.md-segmented-option) {
    min-height: 30px;
    padding: 4px 8px;
  }
  :global(.md-mobile-sheet-body.reader-toc-scroll:last-child) {
    padding: 0 14px max(20px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
  .reader-toc-summary { margin: 0 8px 10px; }
  .reader-toc-card { border-radius: 18px; }
  .reader-toc-list .md-drawer-list-item { border-radius: 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .reader-toc-list button, .reader-toc-pages button { transition: none; }
}
</style>
