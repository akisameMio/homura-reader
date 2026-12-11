import type { ChapterItem, ReaderPage } from '../types.ts';

export interface BookBookmark {
  id: string;
  bookId: string;
  chapterIndex: number;
  chapterRatio: number;
  pageIndex: number;
  pageNumber: number;
  chapterTitle: string;
  excerpt: string;
  createdAt: number;
}

export interface BookmarkExcerptOptions {
  chapter?: ChapterItem | null;
  chapterRatio?: number;
  chapterTitle?: string;
  fallbackLabel?: string;
}

const BOOKMARKS_STORAGE_KEY = 'homura_bookmarks_v1';
const EXCERPT_MAX_CHARS = 86;
const SKIP_TEXT_ANCESTORS = 'style, script, svg, head, rt, rp, .reader-chapter';
const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6';

let memoryFallback: Record<string, BookBookmark[]> | null = null;

function readStorageMap(): Record<string, BookBookmark[]> {
  if (memoryFallback) return { ...memoryFallback };
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(BOOKMARKS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const normalized: Record<string, BookBookmark[]> = {};
    for (const [bookId, list] of Object.entries(parsed)) {
      if (!Array.isArray(list)) continue;
      const valid = list.filter((item): item is BookBookmark => (
        !!item
        && typeof item === 'object'
        && typeof item.id === 'string'
        && item.bookId === bookId
        && Number.isInteger(item.chapterIndex)
        && item.chapterIndex >= -1
        && Number.isFinite(item.chapterRatio)
        && Number.isInteger(item.pageIndex)
        && item.pageIndex >= 0
        && Number.isInteger(item.pageNumber)
        && item.pageNumber > 0
        && typeof item.chapterTitle === 'string'
        && typeof item.excerpt === 'string'
        && Number.isFinite(item.createdAt)
      ));
      if (valid.length) normalized[bookId] = valid;
    }
    return normalized;
  } catch {
    return {};
  }
}

function writeStorageMap(map: Record<string, BookBookmark[]>) {
  memoryFallback = map;
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(BOOKMARKS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 忽略存储配额或隐私模式异常，保留内存态
    return;
  }
  memoryFallback = null;
}

export function listBookBookmarks(bookId: string): BookBookmark[] {
  if (!bookId) return [];
  const map = readStorageMap();
  const list = map[bookId];
  return Array.isArray(list) ? [...list].sort((a, b) => b.createdAt - a.createdAt) : [];
}

export function saveBookBookmarks(bookId: string, list: BookBookmark[]): BookBookmark[] {
  if (!bookId) return [];
  const sorted = [...list].sort((a, b) => b.createdAt - a.createdAt);
  const map = readStorageMap();
  if (sorted.length) map[bookId] = sorted;
  else delete map[bookId];
  writeStorageMap(map);
  return sorted;
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
};

const RAW_SKIP_TAGS = new Set(['script', 'style']);
const SKIP_TAG_NAMES = new Set(['style', 'script', 'svg', 'head', 'noscript', 'template', 'rt', 'rp']);
const BLOCK_TAG_NAMES = new Set([
  'p', 'div', 'br', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote', 'section', 'article', 'tr'
]);
const VOID_TAG_NAMES = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

/** 单趟解码常见 HTML 实体，避免 &amp;lt; 等字符发生二次反转义 */
function decodeBasicEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|nbsp|amp|lt|gt|quot|apos);/gi, (_match, token: string) => {
    const lower = token.toLowerCase();
    if (lower in NAMED_HTML_ENTITIES) return NAMED_HTML_ENTITIES[lower];
    const isHex = lower.startsWith('#x');
    const code = parseInt(isHex ? lower.slice(2) : lower.slice(1), isHex ? 16 : 10);
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : '\uFFFD';
  });
}

function normalizeText(text: string): string {
  return text.replace(/[\s\u3000]+/g, ' ').trim();
}

function stripLeadingChapterTitle(plain: string, chapterTitle: string): string {
  const title = normalizeText(chapterTitle);
  if (!title || plain.length <= title.length) return plain;
  if (plain.startsWith(title)) {
    const rest = plain.slice(title.length).replace(/^[\s:：·—\-]+/, '').trim();
    if (rest) return rest;
  }
  return plain;
}

function truncateExcerpt(text: string): string {
  const clean = normalizeText(text);
  if (!clean) return '';
  return clean.length > EXCERPT_MAX_CHARS ? `${clean.slice(0, EXCERPT_MAX_CHARS)}…` : clean;
}

function slicePlainByRatio(plain: string, ratio: number): string {
  if (!plain) return '';
  const clamped = Number.isFinite(ratio) ? Math.min(0.95, Math.max(0, ratio)) : 0;
  if (clamped <= 0.02 || plain.length <= EXCERPT_MAX_CHARS) {
    return truncateExcerpt(plain);
  }
  let start = Math.floor(plain.length * clamped);
  // 在偏移附近尽量对齐到下一句句首，避免从半个词中间截断
  const searchFrom = Math.max(0, start - 24);
  const searchTo = Math.min(plain.length, start + 48);
  const windowText = plain.slice(searchFrom, searchTo);
  const boundary = windowText.search(/[。！？!?…」』”\n]/);
  if (boundary >= 0) {
    const candidate = searchFrom + boundary + 1;
    if (candidate < plain.length - 12) start = candidate;
  }
  const sliced = plain.slice(start).replace(/^[\s，,、。！？!?:：;；…—\-]+/, '').trim();
  return truncateExcerpt(sliced || plain.slice(start));
}

function hasSkippedChapterClass(attrs: string): boolean {
  return /\bclass\s*=\s*(?:"[^"]*\breader-chapter(?:-rule)?\b[^"]*"|'[^']*\breader-chapter(?:-rule)?\b[^']*'|reader-chapter(?:-rule)?\b)/i.test(attrs);
}

/** 在浏览器 / DOM 环境中用 HTML 解析器安全提取正文纯文本 */
function extractPlainTextWithDom(source: string): string | null {
  if (typeof DOMParser === 'undefined') return null;
  try {
    const doc = new DOMParser().parseFromString(source, 'text/html');
    const body = doc.body;
    if (!body) return null;
    body
      .querySelectorAll('style, script, svg, head, noscript, template, rt, rp, .reader-chapter, .reader-chapter-rule')
      .forEach(el => el.remove());
    body.querySelectorAll('br').forEach(br => br.replaceWith(' '));
    body
      .querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, blockquote, section, article, tr')
      .forEach(block => {
        block.append(' ');
      });
    return body.textContent ?? '';
  } catch {
    return null;
  }
}

/** 在无 DOMParser 的纯运行环境中用线性状态机提取正文，避免正则多字符清洗绕过 */
function extractPlainTextFallback(source: string): string {
  const len = source.length;
  const out: string[] = [];
  const skipStack: string[] = [];
  let rawSkipTag: string | null = null;
  let i = 0;

  while (i < len) {
    if (rawSkipTag) {
      const closeNeedle = `</${rawSkipTag}`;
      const lowerRest = source.slice(i).toLowerCase();
      const hit = lowerRest.indexOf(closeNeedle);
      if (hit < 0) break;
      const afterName = i + hit + closeNeedle.length;
      const boundaryChar = source[afterName] ?? '';
      if (boundaryChar === '>' || boundaryChar === '/' || /\s/.test(boundaryChar)) {
        const closeEnd = source.indexOf('>', afterName);
        if (closeEnd < 0) break;
        i = closeEnd + 1;
        rawSkipTag = null;
        out.push(' ');
      } else {
        i = afterName;
      }
      continue;
    }

    if (source.startsWith('<!--', i)) {
      const endComment = source.indexOf('-->', i + 4);
      if (endComment < 0) break;
      i = endComment + 3;
      continue;
    }

    if (source[i] === '<') {
      let j = i + 1;
      let quote: string | null = null;
      let interruptedByLt = false;
      while (j < len) {
        const ch = source[j];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '>') {
          break;
        } else if (ch === '<') {
          interruptedByLt = true;
          break;
        }
        j++;
      }

      if (interruptedByLt) {
        // 丢弃畸形嵌套标签片段（如 <<script> / <scr<script>），从内层 < 继续解析
        i = j;
        continue;
      }
      if (j >= len) {
        // 未闭合标签直接截断，不透出潜在注入文本
        break;
      }

      const rawTag = source.slice(i + 1, j).trim();
      i = j + 1;
      if (!rawTag || rawTag.startsWith('!') || rawTag.startsWith('?')) continue;

      const isClosing = rawTag.startsWith('/');
      const body = isClosing ? rawTag.slice(1).trim() : rawTag;
      const nameMatch = body.match(/^([a-zA-Z][a-zA-Z0-9-]*)/);
      if (!nameMatch) continue;

      const tag = nameMatch[1].toLowerCase();
      const attrs = body.slice(nameMatch[0].length);
      const isSelfClosing = !isClosing && (attrs.trimEnd().endsWith('/') || VOID_TAG_NAMES.has(tag));

      if (isClosing) {
        if (skipStack.length > 0) {
          const idx = skipStack.lastIndexOf(tag);
          if (idx >= 0) {
            skipStack.length = idx;
            if (skipStack.length === 0 && BLOCK_TAG_NAMES.has(tag)) {
              out.push(' ');
            }
          }
        } else if (BLOCK_TAG_NAMES.has(tag)) {
          out.push(' ');
        }
        continue;
      }

      if (skipStack.length === 0 && !isSelfClosing && RAW_SKIP_TAGS.has(tag)) {
        rawSkipTag = tag;
        continue;
      }

      if (skipStack.length > 0) {
        if (!isSelfClosing && tag === skipStack[skipStack.length - 1]) {
          skipStack.push(tag);
        }
        continue;
      }

      const shouldSkipBlock = SKIP_TAG_NAMES.has(tag)
        || (tag === 'div' && hasSkippedChapterClass(attrs));
      if (shouldSkipBlock) {
        if (!isSelfClosing) skipStack.push(tag);
        continue;
      }

      if (BLOCK_TAG_NAMES.has(tag)) {
        out.push(' ');
      }
      continue;
    }

    const nextLt = source.indexOf('<', i);
    const chunk = nextLt < 0 ? source.slice(i) : source.slice(i, nextLt);
    i = nextLt < 0 ? len : nextLt;
    if (skipStack.length === 0) {
      out.push(decodeBasicEntities(chunk.replace(/>/g, '')));
    }
  }

  return out.join('');
}

export function extractExcerptFromHtml(
  rawHtml: string,
  options: { chapterTitle?: string; ratio?: number } = {}
): string {
  const source = String(rawHtml || '').trim();
  if (!source) return '';
  const rawText = extractPlainTextWithDom(source) ?? extractPlainTextFallback(source);
  let plain = normalizeText(rawText);
  if (!plain) return '';
  if (options.chapterTitle) {
    plain = stripLeadingChapterTitle(plain, options.chapterTitle);
  }
  if (options.ratio && options.ratio > 0) {
    return slicePlainByRatio(plain, options.ratio);
  }
  return truncateExcerpt(plain);
}

function rectIntersectsViewport(rect: DOMRect, vp: DOMRect): boolean {
  return rect.width > 0
    && rect.height > 0
    && rect.right > vp.left + 1
    && rect.left < vp.right - 1
    && rect.bottom > vp.top + 1
    && rect.top < vp.bottom - 1;
}

function extractVisibleTextSlice(textNode: Text, range: Range, vp: DOMRect): string {
  const data = textNode.data || '';
  if (!data.trim()) return '';
  range.selectNodeContents(textNode);
  const rects = Array.from(range.getClientRects());
  if (!rects.length) return '';
  const visibleCount = rects.filter(rect => rectIntersectsViewport(rect, vp)).length;
  if (visibleCount === 0) return '';
  if (visibleCount === rects.length) return data;

  // 文本节点跨栏时，用二分定位当前栏首个与最后一个可见字符
  const isCharVisible = (index: number) => {
    range.setStart(textNode, index);
    range.setEnd(textNode, Math.min(data.length, index + 1));
    return Array.from(range.getClientRects()).some(rect => rectIntersectsViewport(rect, vp));
  };

  let start = 0;
  if (!isCharVisible(0)) {
    let lo = 0;
    let hi = data.length - 1;
    let first = data.length;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      range.setStart(textNode, mid);
      range.setEnd(textNode, data.length);
      const tailVisible = Array.from(range.getClientRects()).some(rect => rectIntersectsViewport(rect, vp));
      if (tailVisible) {
        if (isCharVisible(mid)) {
          first = mid;
          hi = mid - 1;
        } else {
          // 当前字符仍在上一栏，继续向右找
          lo = mid + 1;
        }
      } else {
        hi = mid - 1;
      }
    }
    start = first;
  }
  if (start >= data.length) return '';
  return data.slice(start);
}

/** 从当前屏幕上挂载的 EPUB Shadow DOM 多栏视口直接抓取本页可见正文。 */
export function extractVisibleEpubColumnExcerpt(
  chapterIndex: number,
  columnIndex: number,
  chapterTitle = ''
): string {
  if (typeof document === 'undefined' || typeof NodeFilter === 'undefined') return '';
  const selector = `.epub-column-host[data-chapter-index="${chapterIndex}"][data-column-index="${columnIndex}"]`;
  const candidates = [
    ...Array.from(document.querySelectorAll<HTMLElement>(`.stage-buffer-layer:not(.pointer-events-none) ${selector}`)),
    ...Array.from(document.querySelectorAll<HTMLElement>(selector))
  ];
  const host = candidates.find(el => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && Boolean(el.shadowRoot);
  });
  const shadowRoot = host?.shadowRoot;
  if (!shadowRoot) return '';
  const viewport = shadowRoot.querySelector<HTMLElement>('.epub-viewport');
  const doc = shadowRoot.querySelector<HTMLElement>('.epub-doc');
  if (!viewport || !doc) return '';
  const vp = viewport.getBoundingClientRect();
  if (vp.width <= 0 || vp.height <= 0) return '';

  const normalizedTitle = normalizeText(chapterTitle);
  const range = document.createRange();
  const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  let totalChars = 0;

  try {
    let node = walker.nextNode() as Text | null;
    while (node && totalChars < EXCERPT_MAX_CHARS + 16) {
      const parent = node.parentElement;
      if (parent && !parent.closest(SKIP_TEXT_ANCESTORS)) {
        const piece = extractVisibleTextSlice(node, range, vp);
        const cleanPiece = normalizeText(piece);
        if (cleanPiece) {
          const isRepeatedHeading = totalChars === 0
            && normalizedTitle
            && Boolean(parent.closest(HEADING_SELECTOR))
            && cleanPiece === normalizedTitle;
          if (!isRepeatedHeading) {
            parts.push(cleanPiece);
            totalChars += cleanPiece.length + 1;
          }
        }
      }
      node = walker.nextNode() as Text | null;
    }
  } finally {
    range.detach?.();
  }

  const combined = normalizeText(parts.join(' '));
  if (!combined) return '';
  return truncateExcerpt(stripLeadingChapterTitle(combined, chapterTitle));
}

export function extractBookmarkExcerpt(
  page: ReaderPage | null | undefined,
  fallbackOrOptions: string | BookmarkExcerptOptions = ''
): string {
  const options: BookmarkExcerptOptions = typeof fallbackOrOptions === 'string'
    ? { fallbackLabel: fallbackOrOptions }
    : (fallbackOrOptions || {});
  const chapterTitle = options.chapterTitle || String(page?.chapterTitle || page?.title || '').trim();
  const fallbackLabel = options.fallbackLabel ?? '';

  if (page?.type === 'epub-column' && typeof page.chapterIndex === 'number') {
    const visible = extractVisibleEpubColumnExcerpt(
      page.chapterIndex,
      Number(page.columnIndex) || 0,
      chapterTitle
    );
    if (visible) return visible;
  }

  if (page) {
    const rawHtml = String(page.html ?? page.shadowHtml ?? page.htmlContent ?? '').trim();
    if (rawHtml) {
      const fromPage = extractExcerptFromHtml(rawHtml, { chapterTitle });
      if (fromPage) return fromPage;
    }
  }

  if (options.chapter) {
    const chapterHtml = String(options.chapter.shadowHtml ?? options.chapter.htmlContent ?? '').trim();
    if (chapterHtml) {
      const fromChapter = extractExcerptFromHtml(chapterHtml, {
        chapterTitle,
        ratio: options.chapterRatio
      });
      if (fromChapter) return fromChapter;
    }
  }

  return fallbackLabel;
}

export function resolveBookmarkPageIndex(bookmark: BookBookmark, pages: ReaderPage[]): number {
  const total = pages.length;
  if (!total) return 0;
  if (Number.isInteger(bookmark.chapterIndex) && bookmark.chapterIndex >= 0) {
    const start = pages.findIndex(page => page.chapterIndex === bookmark.chapterIndex);
    if (start >= 0) {
      let end = start;
      while (end + 1 < total && pages[end + 1]?.chapterIndex === bookmark.chapterIndex) end++;
      const ratio = Number.isFinite(bookmark.chapterRatio) ? Math.min(1, Math.max(0, bookmark.chapterRatio)) : 0;
      return start + Math.round(ratio * (end - start));
    }
  }
  return Math.min(total - 1, Math.max(0, Math.round(bookmark.pageIndex || 0)));
}

export function findMatchingBookmarksForRange(
  bookmarks: BookBookmark[],
  pages: ReaderPage[],
  start: number,
  end: number
): BookBookmark[] {
  if (!bookmarks.length || !pages.length) return [];
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.min(pages.length - 1, Math.max(start, end));
  return bookmarks.filter(bookmark => {
    const resolved = resolveBookmarkPageIndex(bookmark, pages);
    return resolved >= lo && resolved <= hi;
  });
}

export function formatBookmarkTime(
  createdAt: number,
  t: (key: string, params?: Record<string, unknown>) => string,
  now = Date.now()
): string {
  const date = new Date(createdAt);
  const current = new Date(now);
  const startOfToday = new Date(current.getFullYear(), current.getMonth(), current.getDate()).getTime();
  const startOfTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfTarget) / 86_400_000);
  if (diffDays === 0) return t('今天');
  if (diffDays === 1) return t('昨天');
  if (date.getFullYear() === current.getFullYear()) {
    return t('{0}月{1}日', { 0: date.getMonth() + 1, 1: date.getDate() });
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}
