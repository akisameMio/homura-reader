/* ============================================================================
   HOMURA · EPUB Shadow DOM + CSS Multi-column 分页引擎
   ----------------------------------------------------------------------------
   将流式 EPUB 的每一章（spine item）隔离在 Shadow DOM 内，利用浏览器原生
   CSS Multi-column 自动分栏，完整还原原书排版（版权页、目录、译注、表格、浮图），
   同时实现与既有 NovelPaginatorBase 完全同构的分页接口。
   ========================================================================== */

import { buildEpubBaseCss, buildEpubUserOverrideCss, type EpubUserOverrideOptions } from './epubCss.ts';
import { protectInlineFootnoteMarkers } from './epubFootnotes.ts';
import { resolveFontStack, resolveLineHeight, resolveReaderMetrics } from './readerLayout.ts';
import type { Book, ChapterItem, ReaderLayoutConfig, ReaderPage } from '../types.ts';

/** 单页多栏视口内的隐形栏间距：防止相邻栏内容渗入当前裁剪视口。 */
export const EPUB_COLUMN_GAP = 40;
/** 像素容差：避免亚像素取整多出 1 页空白尾栏。 */
const COLUMN_EXTENT_EPSILON = 2;

export interface EpubColumnGeometry {
  width: number;
  height: number;
  gap: number;
  vertical: boolean;
  stride: number;
}

export interface EpubColumnPageEntry extends ReaderPage {
  type: 'epub-column';
  title: string;
  chapterIndex: number;
  columnIndex: number;
  pageNumber: number;
  anchorIds?: string[];
  provisional?: boolean;
}

export interface EpubColumnPaginator {
  complete: boolean;
  cacheKey: string;
  totalChapters: number;
  pages?: EpubColumnPageEntry[];
  hasPaginatedChapter(chapterIndex: number): boolean;
  paginateChapter(chapterIndex: number): EpubColumnPageEntry[] | void;
  paginateChapterSteps(chapterIndex: number): Generator<void, EpubColumnPageEntry[] | void>;
  repaginateChapter?(chapterIndex: number): EpubColumnPageEntry[] | void;
  buildPages(options?: { provisional?: boolean }): EpubColumnPageEntry[];
  isComplete(): boolean;
  commitCache(): EpubColumnPageEntry[];
}

const EPUB_COLUMN_CACHE_LIMIT = 6;
const USER_SHEET_CACHE_LIMIT = 8;
const epubColumnPageCache = new WeakMap<Book, { chapters: Book['chapters']; layouts: Map<string, EpubColumnPageEntry[]> }>();
const bookSheetCache = new WeakMap<Book, Map<string, CSSStyleSheet>>();
const userSheetCache = new Map<string, CSSStyleSheet>();
let cachedBaseSheet: CSSStyleSheet | null = null;
let cachedScrollLayoutSheet: CSSStyleSheet | null = null;

function supportsAdoptedStyleSheets(): boolean {
  return typeof CSSStyleSheet !== 'undefined'
    && typeof CSSStyleSheet.prototype.replaceSync === 'function'
    && typeof ShadowRoot !== 'undefined'
    && 'adoptedStyleSheets' in ShadowRoot.prototype;
}

function getBaseStyleSheet(): CSSStyleSheet | null {
  if (!supportsAdoptedStyleSheets()) return null;
  if (!cachedBaseSheet) {
    cachedBaseSheet = new CSSStyleSheet();
    cachedBaseSheet.replaceSync(buildEpubBaseCss());
  }
  return cachedBaseSheet;
}

function getScrollLayoutStyleSheet(): CSSStyleSheet | null {
  if (!supportsAdoptedStyleSheets()) return null;
  if (!cachedScrollLayoutSheet) {
    cachedScrollLayoutSheet = new CSSStyleSheet();
    cachedScrollLayoutSheet.replaceSync(buildEpubScrollLayoutCss());
  }
  return cachedScrollLayoutSheet;
}

function getUserStyleSheet(cssText: string): CSSStyleSheet | null {
  if (!supportsAdoptedStyleSheets()) return null;
  let sheet = userSheetCache.get(cssText);
  if (sheet) {
    userSheetCache.delete(cssText);
    userSheetCache.set(cssText, sheet);
    return sheet;
  }
  sheet = new CSSStyleSheet();
  sheet.replaceSync(cssText);
  userSheetCache.set(cssText, sheet);
  while (userSheetCache.size > USER_SHEET_CACHE_LIMIT) {
    const oldest = userSheetCache.keys().next().value;
    if (oldest !== undefined) userSheetCache.delete(oldest);
  }
  return sheet;
}

function getBookStyleSheet(book: Book, key: string, cssText: string): CSSStyleSheet | null {
  if (!supportsAdoptedStyleSheets()) return null;
  let map = bookSheetCache.get(book);
  if (!map) {
    map = new Map();
    bookSheetCache.set(book, map);
  }
  let sheet = map.get(key);
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(cssText);
    map.set(key, sheet);
  }
  return sheet;
}

/** 判断书籍是否为具备 Shadow HTML 的流式 EPUB / CHM / AZW3(KF8)（翻页与纵向滚动共用前置条件）。 */
export function hasEpubShadowContent(book: Book | null | undefined): boolean {
  if (!book || book.type === 'manga' || (book.format !== 'epub' && book.format !== 'chm' && book.format !== 'azw3' && book.format !== 'mobi') || book.epubFixedLayout) return false;
  const chapters = book.chapters;
  return Array.isArray(chapters) && chapters.some(chap => typeof chap?.shadowHtml === 'string');
}

/** 仅当具备 Shadow HTML 的流式 EPUB 且用户未关闭「跟随原书排版」时启用 Shadow DOM。 */
export function shouldUseEpubShadow(book: Book | null | undefined, layoutConfig?: ReaderLayoutConfig): boolean {
  if (layoutConfig?.followBookLayout === false) return false;
  return hasEpubShadowContent(book);
}

/** 仅对具备 Shadow HTML 的流式 EPUB 翻页模式启用多栏引擎；TXT / MOBI / 漫画继续走既有路径。 */
export function shouldUseEpubColumns(book: Book | null | undefined, layoutConfig: ReaderLayoutConfig): boolean {
  if (layoutConfig.direction === 'vertical') return false;
  return shouldUseEpubShadow(book, layoutConfig);
}

export function resolveEpubColumnGeometry(
  width: number,
  height: number,
  vertical: boolean,
  gap = EPUB_COLUMN_GAP
): EpubColumnGeometry {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  const safeGap = Math.max(0, Math.round(gap));
  return {
    width: safeWidth,
    height: safeHeight,
    gap: safeGap,
    vertical,
    stride: (vertical ? safeHeight : safeWidth) + safeGap
  };
}

/** 计算显示章内第 columnIndex 栏所需的 CSS transform。 */
export function epubColumnTransform(columnIndex: number, geometry: EpubColumnGeometry): string {
  const offset = -Math.max(0, columnIndex) * geometry.stride;
  return geometry.vertical
    ? `translate3d(0, ${offset}px, 0)`
    : `translate3d(${offset}px, 0, 0)`;
}

/** 构建多栏视口与列流的布局 CSS（独立于原书 CSS，确保精确分栏）。 */
export function buildEpubColumnLayoutCss(geometry: EpubColumnGeometry): string {
  const columnWidth = geometry.vertical ? geometry.height : geometry.width;
  return [
    `.epub-viewport { position: relative; width: ${geometry.width}px; height: ${geometry.height}px; overflow: hidden; contain: layout style paint; }`,
    `.epub-columns { width: ${geometry.width}px; height: ${geometry.height}px; column-width: ${columnWidth}px; column-gap: ${geometry.gap}px; column-fill: auto; -webkit-column-width: ${columnWidth}px; -webkit-column-gap: ${geometry.gap}px; }`,
    '.epub-end-sentinel { display: inline-block; width: 0; height: 0; line-height: 0; font-size: 0; overflow: hidden; visibility: hidden; vertical-align: top; }'
  ].join('\n');
}

/** 构建纵向滚动视图专用的 Shadow DOM 布局 CSS。 */
export function buildEpubScrollLayoutCss(): string {
  return [
    ':host { display: block; width: 100%; user-select: text; -webkit-user-select: text; }',
    '.epub-doc { width: 100%; height: auto; }',
    '.epub-doc img, .epub-doc svg { max-height: 85vh; max-height: 85dvh; }'
  ].join('\n');
}

/** 收集某章需要的全部原书 CSS 文本（外部样式表 + 章内 <style>）。 */
export function collectChapterCssTexts(book: Book, chapter: ChapterItem): Array<{ key: string; css: string }> {
  const result: Array<{ key: string; css: string }> = [];
  const sheets = book.epubStyleSheets;
  if (sheets && Array.isArray(chapter.stylePaths)) {
    for (const path of chapter.stylePaths) {
      const css = sheets[path];
      if (typeof css === 'string' && css) result.push({ key: `path:${path}`, css });
    }
  }
  if (Array.isArray(chapter.inlineStyles)) {
    chapter.inlineStyles.forEach((css, index) => {
      if (css) result.push({ key: `inline:${chapter.sourcePath || ''}:${index}:${css.length}`, css });
    });
  }
  return result;
}

function applyShadowLayerStyles(
  shadowRoot: ShadowRoot,
  book: Book,
  chapter: ChapterItem,
  layoutCss: string,
  layoutSheet: CSSStyleSheet | null,
  userCss: string
) {
  const chapterCssList = collectChapterCssTexts(book, chapter);

  if (supportsAdoptedStyleSheets()) {
    const sheets: CSSStyleSheet[] = [];
    const base = getBaseStyleSheet();
    if (base) sheets.push(base);
    if (layoutSheet) sheets.push(layoutSheet);
    for (const entry of chapterCssList) {
      const sheet = getBookStyleSheet(book, entry.key, entry.css);
      if (sheet) sheets.push(sheet);
    }
    const userSheet = getUserStyleSheet(userCss);
    if (userSheet) sheets.push(userSheet);
    shadowRoot.adoptedStyleSheets = sheets;
    return;
  }

  // 回退路径（如 JSDOM 或旧版 WebView）：写入 ShadowRoot 内部 <style>
  shadowRoot.querySelectorAll('style[data-epub-layer]').forEach(node => node.remove());
  const doc = shadowRoot.ownerDocument;
  const appendStyle = (layer: string, text: string) => {
    const el = doc.createElement('style');
    el.setAttribute('data-epub-layer', layer);
    el.textContent = text;
    shadowRoot.prepend(el);
  };
  // 按倒序 prepend，确保最终 DOM 顺序为 Base → Layout → Book → User
  appendStyle('user', userCss);
  for (let i = chapterCssList.length - 1; i >= 0; i--) {
    appendStyle(`book-${i}`, chapterCssList[i].css);
  }
  appendStyle('layout', layoutCss);
  appendStyle('base', buildEpubBaseCss());
}

const LAYOUT_SHEET_CACHE_LIMIT = 8;
const layoutSheetCache = new Map<string, CSSStyleSheet>();

function getLayoutStyleSheet(cssText: string): CSSStyleSheet | null {
  if (!supportsAdoptedStyleSheets()) return null;
  let sheet = layoutSheetCache.get(cssText);
  if (sheet) {
    layoutSheetCache.delete(cssText);
    layoutSheetCache.set(cssText, sheet);
    return sheet;
  }
  sheet = new CSSStyleSheet();
  sheet.replaceSync(cssText);
  layoutSheetCache.set(cssText, sheet);
  while (layoutSheetCache.size > LAYOUT_SHEET_CACHE_LIMIT) {
    const oldest = layoutSheetCache.keys().next().value;
    if (oldest !== undefined) layoutSheetCache.delete(oldest);
  }
  return sheet;
}

/** 将三层样式表（Base + Layout + Book CSS + User Override）应用到指定 ShadowRoot。 */
export function applyEpubShadowStyles(
  shadowRoot: ShadowRoot,
  book: Book,
  chapter: ChapterItem,
  geometry: EpubColumnGeometry,
  userOptions: EpubUserOverrideOptions
) {
  const layoutCss = buildEpubColumnLayoutCss(geometry);
  const userCss = buildEpubUserOverrideCss({
    ...userOptions,
    chmCompat: book.format === 'chm',
    writingMode: geometry.vertical ? 'vertical-rl' : 'horizontal-tb'
  });
  const layoutSheet = getLayoutStyleSheet(layoutCss);
  applyShadowLayerStyles(shadowRoot, book, chapter, layoutCss, layoutSheet, userCss);
}

/** 将纵向滚动三层样式表（Base + Scroll Layout + Book CSS + User Override）应用到指定 ShadowRoot。 */
export function applyEpubScrollShadowStyles(
  shadowRoot: ShadowRoot,
  book: Book,
  chapter: ChapterItem,
  userOptions: EpubUserOverrideOptions
) {
  const layoutCss = buildEpubScrollLayoutCss();
  const userCss = buildEpubUserOverrideCss({
    ...userOptions,
    chmCompat: book.format === 'chm',
    writingMode: 'horizontal-tb'
  });
  applyShadowLayerStyles(shadowRoot, book, chapter, layoutCss, getScrollLayoutStyleSheet(), userCss);
}

/** 在纵向滚动 ShadowRoot 内挂载（或复用）.epub-doc 正文容器。 */
export function mountEpubScrollChapterDom(
  shadowRoot: ShadowRoot,
  shadowHtml: string,
  chapterIndex: number
): HTMLDivElement {
  const owner = shadowRoot.ownerDocument;
  let doc = shadowRoot.querySelector<HTMLDivElement>('.epub-doc');
  if (!doc) {
    shadowRoot.querySelectorAll('.epub-viewport, .epub-doc').forEach(node => node.remove());
    doc = owner.createElement('div');
    doc.className = 'epub-doc';
    shadowRoot.appendChild(doc);
  }
  doc.setAttribute('data-chapter-index', String(chapterIndex));
  doc.innerHTML = shadowHtml || '<p>（本章无正文内容）</p>';
  protectInlineFootnoteMarkers(doc);
  return doc;
}

/** 判断章节容器是否仅包含图片/SVG 等媒体元素（忽略空白与 SVG title/desc 元文本）。 */
export function isMediaOnlyElement(root: Element): boolean {
  if (!root.querySelector('img, svg, image')) return false;
  const walker = root.ownerDocument.createTreeWalker(root, typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4);
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    const tag = (parent?.localName || parent?.tagName || '').toLowerCase();
    if (tag !== 'title' && tag !== 'desc' && tag !== 'style' && tag !== 'script' && !parent?.closest('.epub-end-sentinel')) {
      if ((node.textContent || '').replace(/[\s\u00a0\u200b-\u200d\ufeff]+/g, '').length > 0) {
        return false;
      }
    }
    node = walker.nextNode();
  }
  return true;
}

/** 在指定 ShadowRoot 内挂载（或复用）视口、列流与 .epub-doc 正文容器。 */
export function mountEpubChapterDom(
  shadowRoot: ShadowRoot,
  shadowHtml: string,
  chapterIndex: number,
  includeSentinel = false
): { viewport: HTMLDivElement; columns: HTMLDivElement; doc: HTMLDivElement } {
  const owner = shadowRoot.ownerDocument;
  let viewport = shadowRoot.querySelector<HTMLDivElement>('.epub-viewport');
  let columns = viewport?.querySelector<HTMLDivElement>('.epub-columns') ?? null;
  let doc = columns?.querySelector<HTMLDivElement>('.epub-doc') ?? null;

  if (!viewport || !columns || !doc) {
    shadowRoot.querySelectorAll('.epub-viewport').forEach(node => node.remove());
    viewport = owner.createElement('div');
    viewport.className = 'epub-viewport';
    columns = owner.createElement('div');
    columns.className = 'epub-columns';
    doc = owner.createElement('div');
    doc.className = 'epub-doc';
    columns.appendChild(doc);
    viewport.appendChild(columns);
    shadowRoot.appendChild(viewport);
  }

  doc.setAttribute('data-chapter-index', String(chapterIndex));
  doc.innerHTML = shadowHtml || '<p>（本章无正文内容）</p>';
  protectInlineFootnoteMarkers(doc);
  if (isMediaOnlyElement(doc)) {
    doc.setAttribute('data-epub-media-only', 'true');
  } else {
    doc.removeAttribute('data-epub-media-only');
  }
  if (includeSentinel) {
    const sentinel = owner.createElement('span');
    sentinel.className = 'epub-end-sentinel';
    sentinel.setAttribute('data-epub-end', '');
    doc.appendChild(sentinel);
  }
  return { viewport, columns, doc };
}

/** 依据当前布局指标与排版配置构建供 Shadow DOM 使用的用户排版参数。 */
export function resolveEpubUserOptions(
  layoutConfig: ReaderLayoutConfig,
  overrides: Partial<EpubUserOverrideOptions> = {}
): EpubUserOverrideOptions {
  const fontSize = Number(layoutConfig.fontSize) || 18;
  const fontFamily = resolveFontStack(layoutConfig.fontFamily, layoutConfig.latinFontFamily);
  const lineHeight = resolveLineHeight(layoutConfig.lineHeight);
  const writingMode = layoutConfig.verticalText === true && layoutConfig.direction !== 'vertical'
    ? 'vertical-rl'
    : 'horizontal-tb';
  return {
    fontSize,
    fontFamily,
    lineHeight,
    writingMode,
    forceFontFamily: layoutConfig.fontFamily !== 'system' || Boolean(layoutConfig.latinFontFamily && layoutConfig.latinFontFamily !== 'follow'),
    forceLineHeight: layoutConfig.lineHeight === 'tight' || layoutConfig.lineHeight === 'loose',
    ...overrides
  };
}

/** 过滤真实布局下没有任何可见文字或媒体元素的空栏（无真实布局时保留全部栏）。 */
export function resolveNonEmptyColumns(
  doc: Element,
  columns: Element,
  columnCount: number,
  geometry: EpubColumnGeometry
): number[] {
  const colsRect = columns.getBoundingClientRect();
  const hasRealLayout = geometry.vertical ? colsRect.height > 0 : colsRect.width > 0;
  const all = Array.from({ length: columnCount }, (_, i) => i);
  if (!hasRealLayout || columnCount <= 1) return all;

  const baseStart = geometry.vertical ? colsRect.top : colsRect.left;
  const occupied = new Set<number>();

  const markRect = (rect: DOMRect | DOMRectReadOnly | null | undefined) => {
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const rawStart = (geometry.vertical ? rect.top : rect.left) - baseStart;
    const rawEnd = (geometry.vertical ? rect.bottom : rect.right) - baseStart;
    if (rawEnd <= COLUMN_EXTENT_EPSILON) return;
    const startCol = Math.max(0, Math.min(columnCount - 1, Math.floor((rawStart + COLUMN_EXTENT_EPSILON) / geometry.stride)));
    const endCol = Math.max(startCol, Math.min(columnCount - 1, Math.floor((rawEnd - COLUMN_EXTENT_EPSILON) / geometry.stride)));
    for (let col = startCol; col <= endCol; col++) {
      occupied.add(col);
    }
  };

  doc.querySelectorAll('img, svg, image, video, canvas, hr, table, iframe').forEach(el => {
    markRect(el.getBoundingClientRect());
  });

  if (typeof doc.ownerDocument?.createRange === 'function') {
    const walker = doc.ownerDocument.createTreeWalker(doc, typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4);
    let node = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      const tag = (parent?.localName || parent?.tagName || '').toLowerCase();
      if (tag !== 'title' && tag !== 'desc' && tag !== 'style' && tag !== 'script' && !parent?.closest('.epub-end-sentinel')) {
        if ((node.textContent || '').replace(/[\s\u00a0\u200b-\u200d\ufeff]+/g, '').length > 0) {
          const range = doc.ownerDocument.createRange();
          range.selectNodeContents(node);
          const rects = typeof range.getClientRects === 'function' ? range.getClientRects() : [];
          for (const rect of Array.from(rects)) {
            markRect(rect);
          }
        }
      }
      node = walker.nextNode();
    }
  }

  if (occupied.size === 0) return [0];
  return Array.from(occupied).sort((a, b) => a - b);
}

/** 测量单章在 CSS Multi-column 下的总栏数，并收集每个带 id 锚点所在的栏索引。 */
export function measureEpubChapterColumns(
  book: Book,
  chapter: ChapterItem,
  chapterIndex: number,
  measurer: HTMLElement,
  geometry: EpubColumnGeometry,
  userOptions: EpubUserOverrideOptions
): { columnCount: number; columnIndices: number[]; anchorsByColumn: Map<number, string[]> } {
  const host = measurer.ownerDocument.createElement('div');
  host.style.cssText = `position:relative;width:${geometry.width}px;height:${geometry.height}px;overflow:hidden;`;
  host.style.setProperty('--reader-flow-height', `${geometry.height}px`);
  measurer.innerHTML = '';
  measurer.appendChild(host);

  const shadowRoot = host.attachShadow({ mode: 'open' });
  applyEpubShadowStyles(shadowRoot, book, chapter, geometry, userOptions);
  const { columns, doc } = mountEpubChapterDom(shadowRoot, chapter.shadowHtml || chapter.htmlContent || '', chapterIndex, true);

  const colsRect = columns.getBoundingClientRect();
  const sentinel = doc.querySelector<HTMLElement>('[data-epub-end]');
  const sentinelRect = sentinel?.getBoundingClientRect();

  let extent: number;
  if (geometry.vertical) {
    const sentinelSpan = sentinelRect && colsRect.height > 0 ? sentinelRect.bottom - colsRect.top : 0;
    extent = Math.max(columns.scrollHeight, sentinelSpan, geometry.height);
  } else {
    const sentinelSpan = sentinelRect && colsRect.width > 0 ? sentinelRect.right - colsRect.left : 0;
    extent = Math.max(columns.scrollWidth, sentinelSpan, geometry.width);
  }

  const rawColumnCount = Math.max(1, Math.ceil((extent + geometry.gap - COLUMN_EXTENT_EPSILON) / geometry.stride));
  const columnIndices = resolveNonEmptyColumns(doc, columns, rawColumnCount, geometry);

  // 记录各带 id 锚点对应的栏索引，供目录/脚注跳转 O(1) 定位
  const anchorsByColumn = new Map<number, string[]>();
  const baseStart = geometry.vertical ? colsRect.top : colsRect.left;
  const hasRealLayout = geometry.vertical ? colsRect.height > 0 : colsRect.width > 0;
  doc.querySelectorAll<HTMLElement>('[id]').forEach(el => {
    const id = el.id;
    if (!id) return;
    let col = columnIndices[0] ?? 0;
    if (hasRealLayout) {
      const rect = el.getBoundingClientRect();
      const offset = (geometry.vertical ? rect.top : rect.left) - baseStart;
      const rawCol = Math.max(0, Math.min(rawColumnCount - 1, Math.floor((offset + COLUMN_EXTENT_EPSILON) / geometry.stride)));
      col = columnIndices.includes(rawCol) ? rawCol : (columnIndices.find(c => c >= rawCol) ?? columnIndices[columnIndices.length - 1] ?? 0);
    }
    let list = anchorsByColumn.get(col);
    if (!list) {
      list = [];
      anchorsByColumn.set(col, list);
    }
    list.push(id);
  });

  measurer.innerHTML = '';
  return { columnCount: columnIndices.length, columnIndices, anchorsByColumn };
}

function computeEpubColumnMetrics(layoutConfig: ReaderLayoutConfig) {
  const vw = window.innerWidth || 1024;
  const vh = document.documentElement.clientHeight || window.innerHeight || 768;
  const stage = document.querySelector('[data-reader-stage]');
  const metrics = resolveReaderMetrics({
    width: stage?.clientWidth || vw,
    height: stage?.clientHeight || vh,
    layout: layoutConfig as unknown as Parameters<typeof resolveReaderMetrics>[0]['layout'],
    compact: vw < 900
  });
  const vertical = layoutConfig.verticalText === true && layoutConfig.direction !== 'vertical';
  const geometry = resolveEpubColumnGeometry(metrics.textWidth, metrics.textHeight, vertical);
  const cacheKey = [
    'epub-col',
    metrics.textWidth,
    metrics.textHeight,
    layoutConfig.fontSize,
    layoutConfig.spread,
    layoutConfig.fontFamily || 'system',
    layoutConfig.latinFontFamily || 'follow',
    layoutConfig.lineHeight || 'normal',
    layoutConfig.pageMargin || 'normal',
    vertical ? 'vertical-rl' : 'horizontal-tb'
  ].join('|');
  return { geometry, cacheKey };
}

/** 创建与 NovelPaginatorBase 同构的 EPUB 多栏增量分页器。 */
export function createEpubColumnPaginator(
  book: Book,
  layoutConfig: ReaderLayoutConfig,
  measurer: HTMLElement
): EpubColumnPaginator {
  const sourceChapters = book.chapters;
  const chapters = sourceChapters || [];
  const { geometry, cacheKey } = computeEpubColumnMetrics(layoutConfig);
  const entry = epubColumnPageCache.get(book);
  const layouts = entry?.chapters === sourceChapters ? entry?.layouts : undefined;
  const cachedPages = layouts?.get(cacheKey);

  if (layouts && cachedPages) {
    layouts.delete(cacheKey);
    layouts.set(cacheKey, cachedPages);
    return {
      complete: true,
      cacheKey,
      pages: cachedPages,
      totalChapters: chapters.length,
      hasPaginatedChapter: chapterIndex => chapterIndex >= 0 && chapterIndex < chapters.length,
      paginateChapter() {},
      *paginateChapterSteps() {},
      repaginateChapter(chapterIndex) {
        return cachedPages.filter(page => page.chapterIndex === chapterIndex);
      },
      buildPages() { return cachedPages; },
      isComplete() { return true; },
      commitCache() { return cachedPages; }
    };
  }

  const userOptions = resolveEpubUserOptions(layoutConfig);
  const chapterPages: Array<EpubColumnPageEntry[] | undefined> = new Array(chapters.length);
  let completedChapters = 0;

  function paginateOneChapter(chapterIndex: number): EpubColumnPageEntry[] | void {
    const chapter = chapters[chapterIndex];
    if (!chapter || chapter.chmLazy) return;
    if (chapterPages[chapterIndex]) return chapterPages[chapterIndex]!;
    const title = chapter.title || `第 ${chapterIndex + 1} 章`;
    const { columnIndices, anchorsByColumn } = measureEpubChapterColumns(
      book,
      chapter,
      chapterIndex,
      measurer,
      geometry,
      userOptions
    );
    const pages: EpubColumnPageEntry[] = [];
    for (let i = 0; i < columnIndices.length; i++) {
      const col = columnIndices[i];
      const anchors = anchorsByColumn.get(col);
      pages.push({
        type: 'epub-column',
        title,
        chapterIndex,
        columnIndex: col,
        pageNumber: i + 1,
        ...(anchors?.length ? { anchorIds: anchors } : {})
      });
    }
    chapterPages[chapterIndex] = pages;
    completedChapters++;
    return pages;
  }

  function* paginateChapterSteps(chapterIndex: number): Generator<void, EpubColumnPageEntry[] | void> {
    const chapter = chapters[chapterIndex];
    if (!chapter || chapter.chmLazy) return;
    if (chapterPages[chapterIndex]) return chapterPages[chapterIndex]!;
    yield;
    return paginateOneChapter(chapterIndex);
  }

  function repaginateChapter(chapterIndex: number): EpubColumnPageEntry[] | void {
    if (chapterIndex < 0 || chapterIndex >= chapters.length) return;
    if (chapterPages[chapterIndex]) {
      chapterPages[chapterIndex] = undefined;
      completedChapters = Math.max(0, completedChapters - 1);
    }
    const cachedEntry = epubColumnPageCache.get(book);
    if (cachedEntry && cachedEntry.chapters === sourceChapters) {
      cachedEntry.layouts.delete(cacheKey);
    }
    const chapter = chapters[chapterIndex];
    if (!chapter || chapter.chmLazy) return;
    return paginateOneChapter(chapterIndex);
  }

  function buildPages({ provisional = false }: { provisional?: boolean } = {}): EpubColumnPageEntry[] {
    const list: EpubColumnPageEntry[] = [];
    for (let cIdx = 0; cIdx < chapters.length; cIdx++) {
      const chapPages = chapterPages[cIdx];
      if (chapPages) {
        for (const page of chapPages) {
          list.push({
            ...page,
            pageNumber: list.length + 1
          });
        }
      } else if (provisional) {
        const chap = chapters[cIdx] || {};
        list.push({
          type: 'epub-column',
          title: chap.title || `第 ${cIdx + 1} 章`,
          chapterIndex: cIdx,
          columnIndex: 0,
          pageNumber: list.length + 1,
          provisional: true
        });
      }
    }
    return list;
  }

  function isComplete() {
    return completedChapters === chapters.length;
  }

  function commitCache() {
    const pages = buildPages();
    measurer.innerHTML = '';
    if (sourceChapters !== book.chapters || !isComplete()) return pages;
    let cacheEntry = epubColumnPageCache.get(book);
    if (!cacheEntry || cacheEntry.chapters !== sourceChapters) {
      cacheEntry = { chapters: sourceChapters, layouts: new Map() };
      epubColumnPageCache.set(book, cacheEntry);
    }
    cacheEntry.layouts.delete(cacheKey);
    cacheEntry.layouts.set(cacheKey, pages);
    while (cacheEntry.layouts.size > EPUB_COLUMN_CACHE_LIMIT) {
      const oldest = cacheEntry.layouts.keys().next().value;
      if (oldest !== undefined) cacheEntry.layouts.delete(oldest);
    }
    return pages;
  }

  return {
    complete: false,
    cacheKey,
    totalChapters: chapters.length,
    hasPaginatedChapter: chapterIndex => Boolean(chapterPages[chapterIndex]),
    paginateChapter: paginateOneChapter,
    paginateChapterSteps,
    repaginateChapter,
    buildPages,
    isComplete,
    commitCache
  };
}
