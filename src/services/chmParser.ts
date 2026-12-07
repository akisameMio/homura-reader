/* ============================================================================
   HOMURA · CHM 懒加载解析器
   ----------------------------------------------------------------------------
   通过原生通道读取 CHM：小/中型文档分批全量读取并净化，超大型文档先构建轻量章节
   列表并预加载首读窗口，其余章节随翻页按需拉取，兼顾开书速度与内存占用。
   ========================================================================== */

import type { Book, ChapterItem } from '../types.ts';
import { NativeBridgeError, NativeErrorCode } from './nativeRuntime.ts';
import { sanitizeElement, sanitizeEpubHtml } from './sanitize.ts';
import { sanitizeEpubCss } from './epubCss.ts';
import { remapChmOutlineAfterSplit, splitOversizedShadowChapters } from './shadowSplit.ts';
import {
  base64ToUint8Array,
  canUseNativeChm,
  closeNativeChm,
  openNativeChm,
  readNativeChmBinary,
  readNativeChmTextBatch,
  type NativeChmOpenResult
} from './nativeChm.ts';
import {
  decodeHtmlEntities,
  extractHomeHtmlLinks,
  normalizeChmPath,
  parseChmHhc,
  planChmChapters,
  stripHtmlTags,
  type ChmOutlineEntry
} from './chmHhc.ts';

export const CHM_EAGER_MAX_CHAPTERS = 200;
export const CHM_EAGER_MAX_HTML_BYTES = 24 * 1024 * 1024;
export const CHM_TEXT_BATCH_SIZE = 128;
const CHM_MAX_EAGER_CSS_FILES = 64;

export interface ChmChapterItem extends ChapterItem {
  sourcePath: string;
  title: string;
  htmlContent: string;
  shadowHtml?: string;
  stylePaths?: string[];
  inlineStyles?: string[];
  chmLazy: boolean;
}

export interface ChmBook extends Book {
  format: 'chm';
  type: 'novel';
  chapters: ChmChapterItem[] | null;
  epubStyleSheets?: Record<string, string>;
  chmOutline?: ChmOutlineEntry[] | null;
  chmLoadChapters?: ((indices: number[]) => Promise<number[]>) | null;
}

export interface ChmParseOptions {
  id?: string;
  name?: string;
  nativePath?: string;
  metadataOnly?: boolean;
  initialChapterIndex?: number;
  [key: string]: unknown;
}

export interface SanitizeChmHtmlOptions {
  htmlPathMap?: Map<string, string>;
  imagePathMap?: Map<string, string>;
  cssPathMap?: Map<string, string>;
  styleSheets?: Record<string, string>;
}

export interface ExtractedChmChapterContent {
  htmlContent: string;
  shadowHtml: string;
  stylePaths?: string[];
  inlineStyles?: string[];
}

export function makeChmId(): string {
  return `chm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

function chmTitleFromFileName(name: unknown): string {
  const base = String(name || '').split(/[\\/]/).pop() || '';
  return base.replace(/\.chm$/i, '').trim() || '未命名 CHM';
}

function extractHtmlTitle(rawHtml: string | null | undefined): string {
  if (!rawHtml) return '';
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
      const domTitle = doc.querySelector('title')?.textContent?.replace(/\s+/g, ' ').trim();
      if (domTitle) return domTitle;
    } catch {
      // 忽略 DOMParser 异常，回退正则提取
    }
  }
  const match = rawHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  if (!match) return '';
  return decodeHtmlEntities(stripHtmlTags(match[1]))
    .replace(/\s+/g, ' ')
    .trim();
}

function isSafeHttpUrl(rawHref: string): string | null {
  const clean = rawHref.replace(/[\u0000-\u0020\u007f-\u009f]/g, '').trim();
  if (!clean || clean.includes('\\')) return null;
  return /^https?:\/\//i.test(clean) ? clean : null;
}

function resolvePathInMap(
  rawUrl: string,
  sourcePath: string,
  pathMap: Map<string, string>
): { path: string | null; fragment: string; normalized: string | null } {
  const norm = normalizeChmPath(rawUrl, sourcePath);
  if (norm) {
    const hit = pathMap.get(norm.path.toLowerCase());
    if (hit) return { path: hit, fragment: norm.fragment, normalized: norm.path };
  }
  if (sourcePath && !rawUrl.startsWith('/') && !rawUrl.startsWith('\\')) {
    const rootNorm = normalizeChmPath(rawUrl, '');
    if (rootNorm) {
      const rootHit = pathMap.get(rootNorm.path.toLowerCase());
      if (rootHit) return { path: rootHit, fragment: rootNorm.fragment, normalized: rootNorm.path };
    }
  }
  return {
    path: null,
    fragment: norm?.fragment || '',
    normalized: norm?.path || null
  };
}

function normalizeChmShadowLayout(root: Element): void {
  if (!root || !root.ownerDocument) return;
  const doc = root.ownerDocument;
  root.querySelectorAll('col, colgroup').forEach((el) => el.remove());

  // 保留原书样式的同时清除无内容的占位空表，防止旧式 spacer 表格撑出空白框。
  const tables = Array.from(root.querySelectorAll('table')).reverse();
  for (const table of tables) {
    if (!table.isConnected) continue;
    if (!hasMeaningfulContent(table)) {
      const tableId = (table.getAttribute('id') || '').trim();
      if (tableId) {
        const anchor = doc.createElement('span');
        anchor.id = tableId;
        table.replaceWith(anchor);
      } else {
        table.remove();
      }
    }
  }

  // 剥离旧式表格与分隔线的固定像素宽高属性，避免在多栏纸页中横向撑爆。
  root.querySelectorAll('table, thead, tbody, tfoot, tr, td, th, hr').forEach((el) => {
    el.removeAttribute('width');
    el.removeAttribute('height');
    el.removeAttribute('nowrap');
  });
}

export function extractChmChapterContent(
  rawHtml: string,
  sourcePath: string,
  options: SanitizeChmHtmlOptions = {}
): ExtractedChmChapterContent {
  const cleanedRaw = String(rawHtml || '').replace(/^\uFEFF/, '');
  if (!cleanedRaw) return { htmlContent: '', shadowHtml: '' };

  const htmlPathMap = options.htmlPathMap ?? new Map<string, string>();
  const imagePathMap = options.imagePathMap ?? new Map<string, string>();
  const cssPathMap = options.cssPathMap ?? new Map<string, string>();
  const styleSheets = options.styleSheets;

  const dom = new DOMParser().parseFromString(cleanedRaw, 'text/html');
  if (!dom.body) return { htmlContent: '', shadowHtml: '' };

  // 提取原书外部样式表引用与内联 <style>，供 Shadow DOM「跟随原书排版」使用。
  const stylePaths: string[] = [];
  const seenStylePaths = new Set<string>();
  if (cssPathMap.size > 0) {
    dom.querySelectorAll('link[href]').forEach((link) => {
      const rel = (link.getAttribute('rel') || '').toLowerCase();
      const type = (link.getAttribute('type') || '').toLowerCase();
      if (!rel.split(/\s+/).includes('stylesheet') && type !== 'text/css') return;
      const rawHref = (link.getAttribute('href') || '').trim();
      if (!rawHref || isSafeHttpUrl(rawHref)) return;
      const { path: matchedCss } = resolvePathInMap(rawHref, sourcePath, cssPathMap);
      if (!matchedCss || seenStylePaths.has(matchedCss)) return;
      if (styleSheets && !styleSheets[matchedCss]) return;
      seenStylePaths.add(matchedCss);
      stylePaths.push(matchedCss);
    });
  }

  const inlineStyles: string[] = [];
  dom.querySelectorAll('style').forEach((styleEl) => {
    const cleaned = sanitizeEpubCss(styleEl.textContent || '');
    if (cleaned) inlineStyles.push(cleaned);
  });

  // 将 CHM 常见的 <a name="..."> 锚点同步补为 id，供书内跳转定位。
  dom.body.querySelectorAll('a[name]').forEach((anchor) => {
    const name = (anchor.getAttribute('name') || '').trim();
    if (name && !anchor.id) anchor.id = name;
  });

  // 归一化图片路径：命中 CHM 图片索引的改写为 data-zip-path 懒加载，其余仅放行 data:image/。
  dom.body.querySelectorAll('img, image').forEach((imgEl) => {
    const tag = (imgEl.localName || imgEl.tagName).toLowerCase();
    imgEl.removeAttribute('data-zip-path');
    const rawSrc = tag === 'image'
      ? (imgEl.getAttribute('href') || imgEl.getAttribute('xlink:href') || imgEl.getAttribute('src') || '')
      : (imgEl.getAttribute('src') || '');
    const trimmedSrc = rawSrc.trim();
    if (!trimmedSrc) {
      imgEl.remove();
      return;
    }
    if (/^data:image\//i.test(trimmedSrc)) {
      return;
    }
    const { path: matchedImagePath } = resolvePathInMap(trimmedSrc, sourcePath, imagePathMap);
    if (matchedImagePath) {
      imgEl.setAttribute('data-zip-path', matchedImagePath);
      imgEl.removeAttribute('src');
      imgEl.removeAttribute('href');
      imgEl.removeAttribute('xlink:href');
    } else {
      imgEl.remove();
    }
  });

  // 链接带前导斜杠，防止阅读器再次按当前章节所在目录解析。
  dom.body.querySelectorAll('a[href]').forEach((link) => {
    const rawHref = (link.getAttribute('href') || '').trim();
    if (!rawHref) {
      link.removeAttribute('href');
      return;
    }
    const httpUrl = isSafeHttpUrl(rawHref);
    if (httpUrl) {
      link.setAttribute('href', httpUrl);
      return;
    }
    const resolved = resolvePathInMap(rawHref, sourcePath, htmlPathMap);
    const targetPath = resolved.path || resolved.normalized;
    if (targetPath) {
      const path = targetPath.split('/').map(encodeURIComponent).join('/');
      const fragment = resolved.fragment ? `#${encodeURIComponent(resolved.fragment)}` : '';
      link.setAttribute('href', `/${path}${fragment}`);
    } else {
      link.removeAttribute('href');
    }
  });

  const shadowDoc = dom.implementation.createHTMLDocument('');
  for (const child of Array.from(dom.body.childNodes)) {
    shadowDoc.body.appendChild(shadowDoc.importNode(child, true));
  }

  sanitizeElement(dom.body, { preserveStyles: false });
  normalizeChmLayout(dom.body);
  const htmlContent = dom.body.innerHTML.trim();

  sanitizeElement(shadowDoc.body, { preserveStyles: true });
  normalizeChmShadowLayout(shadowDoc.body);
  const shadowHtml = shadowDoc.body.innerHTML.trim();

  return {
    htmlContent,
    shadowHtml,
    ...(stylePaths.length > 0 ? { stylePaths } : {}),
    ...(inlineStyles.length > 0 ? { inlineStyles } : {})
  };
}

export function sanitizeChmHtml(
  rawHtml: string,
  sourcePath: string,
  options: SanitizeChmHtmlOptions = {}
): string {
  return extractChmChapterContent(rawHtml, sourcePath, options).htmlContent;
}

const CHM_TABLE_ATTRS_TO_STRIP = [
  'width', 'height', 'nowrap', 'cellpadding', 'cellspacing', 'border', 'align', 'valign'
];
const CHM_LAYOUT_BLOCK_SELECTOR = 'p, div, h1, h2, h3, h4, h5, h6, ul, ol, dl, blockquote, pre, hr, table';
const CHM_MEDIA_SELECTOR = 'img, svg, image, math, hr';
const CHM_CODE_HINT_RE = /(?:#include\b|std::|->|::|\bfunction\s*\(|\bclass\s+\w+\s*[{:]|\breturn\s+[^；。\n]+;|\b(?:const|let|var|int|void|public|private|struct|template)\s+\w+)/;

function hasMeaningfulContent(el: Element): boolean {
  if (el.querySelector(CHM_MEDIA_SELECTOR)) return true;
  const text = (el.textContent || '').replace(/[\s\u00a0\u200b\ufeff]+/g, '');
  return text.length > 0;
}

function getDirectTableRows(table: Element): HTMLTableRowElement[] {
  const rows: HTMLTableRowElement[] = [];
  for (const child of Array.from(table.children)) {
    const tag = (child.localName || child.tagName).toLowerCase();
    if (tag === 'tr') {
      rows.push(child as HTMLTableRowElement);
    } else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      for (const grand of Array.from(child.children)) {
        if ((grand.localName || grand.tagName).toLowerCase() === 'tr') {
          rows.push(grand as HTMLTableRowElement);
        }
      }
    }
  }
  return rows;
}

function getDirectRowCells(row: Element): HTMLTableCellElement[] {
  const cells: HTMLTableCellElement[] = [];
  for (const child of Array.from(row.children)) {
    const tag = (child.localName || child.tagName).toLowerCase();
    if (tag === 'td' || tag === 'th') {
      cells.push(child as HTMLTableCellElement);
    }
  }
  return cells;
}

function isChmLayoutTable(table: Element): boolean {
  // 嵌套表格在旧式 CHM 中几乎总是外层页面分栏框架，拆解外层保留内层数据表。
  if (table.querySelector('table')) return true;

  const hasCaption = Array.from(table.children).some(
    (child) => (child.localName || child.tagName).toLowerCase() === 'caption'
  );
  const hasThead = Array.from(table.children).some(
    (child) => (child.localName || child.tagName).toLowerCase() === 'thead'
  );
  const rows = getDirectTableRows(table);
  if (rows.length === 0) return true;

  let hasTh = false;
  let maxCols = 0;
  let hasBlockInCell = false;
  for (const row of rows) {
    const cells = getDirectRowCells(row);
    if (cells.length > maxCols) maxCols = cells.length;
    for (const cell of cells) {
      if ((cell.localName || cell.tagName).toLowerCase() === 'th') hasTh = true;
      if (!hasBlockInCell && cell.querySelector(CHM_LAYOUT_BLOCK_SELECTOR)) {
        hasBlockInCell = true;
      }
    }
  }

  if (hasCaption || hasThead || hasTh) return false;
  // 单列包裹表（如 <table width="600"><tr><td>整篇正文</td></tr></table>）
  if (maxCols <= 1) return true;
  // 单行分栏表且单元格内含块级内容
  if (rows.length === 1 && hasBlockInCell) return true;
  // 显式无边框（border="0"）且单元格内含块级布局元素
  const borderAttr = (table.getAttribute('border') || '').trim();
  if (borderAttr === '0' && hasBlockInCell) return true;

  return false;
}

function unwrapLayoutTable(table: Element, doc: Document): void {
  const fragment = doc.createDocumentFragment();
  const tableId = (table.getAttribute('id') || '').trim();
  let firstElement: Element | null = null;

  for (const row of getDirectTableRows(table)) {
    const rowId = (row.getAttribute('id') || '').trim();
    let rowIdPlaced = !rowId;
    for (const cell of getDirectRowCells(row)) {
      const cellId = (cell.getAttribute('id') || '').trim();
      if (!hasMeaningfulContent(cell)) {
        if (cellId) {
          const anchor = doc.createElement('span');
          anchor.id = cellId;
          fragment.appendChild(anchor);
          if (!firstElement) firstElement = anchor;
        }
        continue;
      }
      const div = doc.createElement('div');
      if (cellId) {
        div.id = cellId;
      } else if (!rowIdPlaced && rowId) {
        div.id = rowId;
        rowIdPlaced = true;
      }
      while (cell.firstChild) div.appendChild(cell.firstChild);
      fragment.appendChild(div);
      if (!firstElement) firstElement = div;
    }
    if (!rowIdPlaced && rowId) {
      const anchor = doc.createElement('span');
      anchor.id = rowId;
      fragment.appendChild(anchor);
      if (!firstElement) firstElement = anchor;
    }
  }

  if (tableId) {
    if (firstElement && !firstElement.getAttribute('id')) {
      firstElement.setAttribute('id', tableId);
    } else {
      const anchor = doc.createElement('span');
      anchor.id = tableId;
      fragment.insertBefore(anchor, fragment.firstChild);
    }
  }

  table.replaceWith(fragment);
}

function isProsePreElement(pre: Element): boolean {
  if (pre.querySelector('code, kbd, samp, var, table, img, svg, image, a[href]')) return false;
  const raw = (pre.textContent || '').replace(/\r\n?/g, '\n');
  const compact = raw.replace(/[\s\u00a0\u200b\ufeff]+/g, '');
  if (compact.length < 40) return false;
  if (CHM_CODE_HINT_RE.test(raw)) return false;

  const cjkCount = (compact.match(/[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/g) || []).length;
  if (cjkCount / compact.length < 0.45) return false;

  const codeSymbols = (compact.match(/[{};<>=]/g) || []).length;
  if (codeSymbols / compact.length >= 0.03) return false;

  return true;
}

function joinSoftWrappedLines(chunk: string): string {
  const lines = chunk
    .split('\n')
    .map((line) => line.replace(/^[ \t\u3000\u00a0]+|[ \t\u3000\u00a0]+$/g, ''))
    .filter(Boolean);
  if (lines.length === 0) return '';
  let result = lines[0];
  for (let i = 1; i < lines.length; i++) {
    const prevLast = result.charCodeAt(result.length - 1);
    const nextFirst = lines[i].charCodeAt(0);
    const needSpace = prevLast < 0x2e80 && nextFirst < 0x2e80;
    result += (needSpace ? ' ' : '') + lines[i];
  }
  return result;
}

function convertProsePreToParagraphs(pre: Element, doc: Document): void {
  const normalized = (pre.textContent || '').replace(/\r\n?/g, '\n');
  let rawChunks = normalized
    .split(/\n[ \t\u3000\u00a0]*\n+/)
    .map((c) => c.trim())
    .filter(Boolean);

  if (rawChunks.length <= 1) {
    const byIndent = normalized
      .split(/\n(?=[ \t\u3000\u00a0]{2,})/)
      .map((c) => c.trim())
      .filter(Boolean);
    if (byIndent.length > 1) {
      rawChunks = byIndent;
    } else {
      const byLine = normalized
        .split('\n')
        .map((c) => c.trim())
        .filter(Boolean);
      if (byLine.length > 1) rawChunks = byLine;
    }
  }

  const paragraphs = rawChunks.map(joinSoftWrappedLines).filter(Boolean);
  if (paragraphs.length === 0) {
    pre.remove();
    return;
  }

  const fragment = doc.createDocumentFragment();
  const preId = (pre.getAttribute('id') || '').trim();
  const innerIds = Array.from(pre.querySelectorAll('[id]'))
    .map((el) => (el.getAttribute('id') || '').trim())
    .filter(Boolean);

  paragraphs.forEach((text, index) => {
    const p = doc.createElement('p');
    if (index === 0) {
      if (preId) p.id = preId;
      for (const id of innerIds) {
        if (id === preId) continue;
        const marker = doc.createElement('span');
        marker.id = id;
        p.appendChild(marker);
      }
    }
    p.appendChild(doc.createTextNode(text));
    fragment.appendChild(p);
  });

  pre.replaceWith(fragment);
}

/**
 * 规整旧式 CHM HTML 排版：
 * 1. 清理无内容的占位空表格，拆解嵌套/单列/无边框布局表格，避免双页分栏下横向溢出与嵌套滚动条；
 * 2. 移除表格与分隔线上的固定像素 width/height 等旧式属性，交由阅读器流式排版接管；
 * 3. 将 eTextWizard 等工具整章包裹在 <pre> 中的中文小说正文还原为普通 <p> 段落。
 */
export function normalizeChmLayout(root: Element): void {
  if (!root || !root.ownerDocument) return;
  const doc = root.ownerDocument;

  root.querySelectorAll('col, colgroup').forEach((el) => el.remove());

  // 自底向上处理表格：先清理空占位表，再拆解外层布局表，保留真正的数据表。
  const tables = Array.from(root.querySelectorAll('table')).reverse();
  for (const table of tables) {
    if (!table.isConnected) continue;
    if (!hasMeaningfulContent(table)) {
      const tableId = (table.getAttribute('id') || '').trim();
      if (tableId) {
        const anchor = doc.createElement('span');
        anchor.id = tableId;
        table.replaceWith(anchor);
      } else {
        table.remove();
      }
      continue;
    }
    if (isChmLayoutTable(table)) {
      unwrapLayoutTable(table, doc);
    }
  }

  root.querySelectorAll('table, thead, tbody, tfoot, tr, td, th, hr').forEach((el) => {
    for (const attr of CHM_TABLE_ATTRS_TO_STRIP) {
      el.removeAttribute(attr);
    }
  });

  const preElements = Array.from(root.querySelectorAll('pre'));
  for (const pre of preElements) {
    if (!pre.isConnected) continue;
    if (isProsePreElement(pre)) {
      convertProsePreToParagraphs(pre, doc);
    }
  }
}

export function normalizeChmHtml(html: string): string {
  if (!html || typeof DOMParser === 'undefined') return html || '';
  const dom = new DOMParser().parseFromString(html, 'text/html');
  if (!dom.body) return html;
  normalizeChmLayout(dom.body);
  return dom.body.innerHTML.trim();
}

function buildEntryMaps(opened: NativeChmOpenResult) {
  const htmlPathMap = new Map<string, string>();
  for (const entry of opened.htmlEntries || []) {
    const clean = String(entry?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean && !htmlPathMap.has(clean.toLowerCase())) {
      htmlPathMap.set(clean.toLowerCase(), clean);
    }
  }

  const imagePathMap = new Map<string, string>();
  for (const entry of opened.imageEntries || []) {
    const clean = String(entry?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean && !imagePathMap.has(clean.toLowerCase())) {
      imagePathMap.set(clean.toLowerCase(), clean);
    }
  }

  const cssPathMap = new Map<string, string>();
  for (const rawPath of opened.cssEntries || []) {
    const clean = String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean && !cssPathMap.has(clean.toLowerCase())) {
      cssPathMap.set(clean.toLowerCase(), clean);
    }
  }

  return { htmlPathMap, imagePathMap, cssPathMap };
}

async function readChmCover(
  archiveId: string,
  coverPath: string | null | undefined
): Promise<{ cover: string | null; coverBlob: Blob | null }> {
  if (!coverPath) return { cover: null, coverBlob: null };
  try {
    const bin = await readNativeChmBinary(archiveId, coverPath);
    const bytes = base64ToUint8Array(bin.bytesBase64);
    if (bytes.byteLength === 0) return { cover: null, coverBlob: null };
    const coverBlob = new Blob([bytes as BlobPart], { type: bin.mime || 'image/jpeg' });
    const cover = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(coverBlob)
      : null;
    return { cover, coverBlob };
  } catch (err) {
    console.warn('[HOMURA] CHM 封面读取失败，回退无封面', err);
    return { cover: null, coverBlob: null };
  }
}

// Rust 单批文本上限 32 MiB；若批量读取被总量截断则二分拆批补读，避免大章静默缺失。
async function readChmTextMap(
  archiveId: string,
  paths: string[],
  cache = new Map<string, string>()
): Promise<Map<string, string>> {
  const pending = [...new Set(paths.filter((p) => !!p && !cache.has(p)))];

  const readBatch = async (batch: string[]) => {
    if (batch.length === 0) return;
    const result = await readNativeChmTextBatch(archiveId, batch);
    for (const item of result.texts) {
      if (item?.path) cache.set(item.path, item.text ?? '');
    }
    const missing = batch.filter((p) => !cache.has(p));
    if (missing.length === 0 || batch.length === 1) return;
    const mid = Math.ceil(missing.length / 2);
    await readBatch(missing.slice(0, mid));
    await readBatch(missing.slice(mid));
  };

  for (let i = 0; i < pending.length; i += CHM_TEXT_BATCH_SIZE) {
    await readBatch(pending.slice(i, i + CHM_TEXT_BATCH_SIZE));
  }

  return cache;
}

export async function hydrateChmChapterWindow(
  book: Book & {
    chmLoadChapters?: ((indices: number[]) => Promise<number[]>) | null;
    chapters?: Array<ChapterItem & { chmLazy?: boolean }> | null;
  } | null | undefined,
  centerIndex: number,
  radiusBefore = 1,
  radiusAfter = 8
): Promise<number[]> {
  if (!book || !Array.isArray(book.chapters) || book.chapters.length === 0) return [];
  if (typeof book.chmLoadChapters !== 'function') return [];

  const total = book.chapters.length;
  const center = Math.max(0, Math.min(total - 1, Math.trunc(Number(centerIndex) || 0)));
  const before = Math.max(0, Math.trunc(radiusBefore));
  const after = Math.max(0, Math.trunc(radiusAfter));
  const from = Math.max(0, center - before);
  const to = Math.min(total - 1, center + after);

  const targets: number[] = [];
  for (let i = center; i <= to; i++) {
    if (book.chapters[i]?.chmLazy === true) targets.push(i);
  }
  for (let i = center - 1; i >= from; i--) {
    if (book.chapters[i]?.chmLazy === true) targets.push(i);
  }

  if (targets.length === 0) return [];
  return await book.chmLoadChapters(targets);
}

export async function parseChmNativeArchive(
  nativePath: string,
  options: ChmParseOptions = {}
): Promise<ChmBook> {
  if (!nativePath) {
    throw new NativeBridgeError(NativeErrorCode.INVALID_DATA, 'CHM 文件路径不能为空', { feature: 'chm' });
  }
  const archiveId = options.id || makeChmId();
  const fallbackTitle = chmTitleFromFileName(options.name || nativePath);
  let coverUrl: string | null = null;

  const opened = await openNativeChm(archiveId, nativePath);
  let sessionClosed = false;
  const safeClose = async () => {
    if (sessionClosed) return;
    sessionClosed = true;
    await closeNativeChm(archiveId).catch(() => {});
  };

  try {
    const { htmlPathMap, imagePathMap, cssPathMap } = buildEntryMaps(opened);
    if (!htmlPathMap.size) {
      throw new NativeBridgeError(NativeErrorCode.INVALID_DATA, 'CHM 中未找到可阅读的 HTML 章节', { feature: 'chm' });
    }
    const cleanHomePath = opened.homePath
      ? (resolvePathInMap(opened.homePath, '', htmlPathMap).path || null)
      : null;

    if (options.metadataOnly) {
      let title = (opened.title || '').trim();
      if (!title && cleanHomePath) {
        const homeTexts = await readChmTextMap(archiveId, [cleanHomePath]);
        title = extractHtmlTitle(homeTexts.get(cleanHomePath));
      }
      const { cover, coverBlob } = await readChmCover(archiveId, opened.coverPath);
      coverUrl = cover;
      return {
        id: archiveId,
        type: 'novel',
        format: 'chm',
        title: title || fallbackTitle,
        cover,
        coverBlob,
        chapters: null,
        pageItems: null,
        pageCount: Math.max(1, opened.htmlEntries?.length || 0),
        metadataOnly: true
      };
    }

    const cleanHhcPath = opened.hhcPath
      ? (normalizeChmPath(opened.hhcPath, '')?.path || '')
      : '';
    const hhcItems = opened.hhcText
      ? parseChmHhc(opened.hhcText, cleanHhcPath, htmlPathMap)
      : [];

    const hhcUniqueHtmlCount = new Set(
      hhcItems.map((item) => item.path?.toLowerCase()).filter(Boolean)
    ).size;
    const totalHtmlCount = htmlPathMap.size;
    const needsHomeLinks = totalHtmlCount > 0 && hhcUniqueHtmlCount / totalHtmlCount < 0.2 && !!cleanHomePath;

    let title = (opened.title || '').trim();
    const rawTextCache = new Map<string, string>();
    let homeLinks: ReturnType<typeof extractHomeHtmlLinks> = [];

    if (cleanHomePath && (needsHomeLinks || !title)) {
      await readChmTextMap(archiveId, [cleanHomePath], rawTextCache);
      const homeHtml = rawTextCache.get(cleanHomePath) || '';
      if (!title) title = extractHtmlTitle(homeHtml);
      if (needsHomeLinks && homeHtml) {
        homeLinks = extractHomeHtmlLinks(homeHtml, cleanHomePath, htmlPathMap);
      }
    }

    const plan = planChmChapters({
      hhcItems,
      homeLinks,
      homePath: cleanHomePath,
      htmlEntries: opened.htmlEntries || []
    });

    const totalHtmlBytes = plan.chapters.reduce((sum, ch) => sum + (ch.size || 0), 0);
    const isLazy = plan.chapters.length > CHM_EAGER_MAX_CHAPTERS || totalHtmlBytes > CHM_EAGER_MAX_HTML_BYTES;

    const epubStyleSheets: Record<string, string> = Object.create(null);
    const cssPaths = Array.from(cssPathMap.values()).slice(0, CHM_MAX_EAGER_CSS_FILES);
    if (cssPaths.length > 0) {
      const { texts } = await readNativeChmTextBatch(archiveId, cssPaths);
      for (const { path, text } of texts) {
        const cleaned = sanitizeEpubCss(text);
        if (cleaned) epubStyleSheets[path] = cleaned;
      }
    }

    const chapters: ChmChapterItem[] = plan.chapters.map((ch) => ({
      title: ch.title,
      sourcePath: ch.path,
      htmlContent: '',
      chmLazy: isLazy
    }));

    const sanitizeOptions: SanitizeChmHtmlOptions = {
      htmlPathMap,
      imagePathMap,
      cssPathMap,
      styleSheets: epubStyleSheets
    };

    const applyExtractedChapter = (chapter: ChmChapterItem, rawHtml: string) => {
      const extracted = extractChmChapterContent(rawHtml, chapter.sourcePath, sanitizeOptions);
      chapter.htmlContent = extracted.htmlContent;
      chapter.shadowHtml = extracted.shadowHtml;
      if (extracted.stylePaths?.length) chapter.stylePaths = extracted.stylePaths;
      if (extracted.inlineStyles?.length) chapter.inlineStyles = extracted.inlineStyles;
    };

    let finalChapters: ChmChapterItem[] = chapters;
    let finalOutline = plan.outline.length > 0 ? plan.outline : null;

    if (!isLazy) {
      await readChmTextMap(archiveId, plan.chapters.map((c) => c.path), rawTextCache);
      let sliceStarted = typeof performance !== 'undefined' ? performance.now() : Date.now();
      for (let i = 0; i < chapters.length; i++) {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now - sliceStarted >= 6) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          sliceStarted = typeof performance !== 'undefined' ? performance.now() : Date.now();
        }
        const rawHtml = rawTextCache.get(chapters[i].sourcePath) || '';
        applyExtractedChapter(chapters[i], rawHtml);
      }
      rawTextCache.clear();
      const split = splitOversizedShadowChapters(chapters, (html) => normalizeChmHtml(sanitizeEpubHtml(html)));
      if (split.changed) {
        finalChapters = split.chapters;
        finalOutline = remapChmOutlineAfterSplit(finalOutline, split.indexRanges, finalChapters);
      }
    }

    const inflightByIndex = new Map<number, Promise<boolean>>();
    const loadChapters = async (indices: number[]): Promise<number[]> => {
      const uniqueIndices = [...new Set(indices)].filter(
        (idx) => Number.isInteger(idx) && idx >= 0 && idx < chapters.length
      );
      if (uniqueIndices.length === 0) return [];

      const waitTasks: Array<{ idx: number; task: Promise<boolean> }> = [];
      const toFetch: number[] = [];

      for (const idx of uniqueIndices) {
        if (!chapters[idx].chmLazy) continue;
        const existing = inflightByIndex.get(idx);
        if (existing) {
          waitTasks.push({ idx, task: existing });
        } else {
          toFetch.push(idx);
        }
      }

      if (toFetch.length > 0) {
        const batchTask = (async () => {
          const textMap = await readChmTextMap(
            archiveId,
            toFetch.map((idx) => chapters[idx].sourcePath),
            rawTextCache
          );
          for (const idx of toFetch) {
            const chapter = chapters[idx];
            if (!chapter.chmLazy) continue;
            const rawHtml = textMap.get(chapter.sourcePath) || '';
            applyExtractedChapter(chapter, rawHtml);
            chapter.chmLazy = false;
            rawTextCache.delete(chapter.sourcePath);
          }
          return true;
        })();

        for (const idx of toFetch) {
          const perIndex = batchTask.finally(() => {
            if (inflightByIndex.get(idx) === perIndex) inflightByIndex.delete(idx);
          });
          inflightByIndex.set(idx, perIndex);
          waitTasks.push({ idx, task: perIndex });
        }
      }

      if (waitTasks.length === 0) return [];
      const settled = await Promise.all(waitTasks.map(({ task }) => task));
      return waitTasks
        .filter((_, position) => settled[position])
        .map(({ idx }) => idx);
    };

    const { cover, coverBlob } = await readChmCover(archiveId, opened.coverPath);
    coverUrl = cover;

    const zipContent = {
      file(path: string) {
        const { path: resolved } = resolvePathInMap(path, '', imagePathMap);
        if (!resolved) return null;
        return {
          async async(type: 'blob' | 'text') {
            if (type !== 'blob') {
              throw new Error(`CHM zipContent 不支持读取类型: ${type}`);
            }
            const bin = await readNativeChmBinary(archiveId, resolved);
            const bytes = base64ToUint8Array(bin.bytesBase64);
            return new Blob([bytes as BlobPart], { type: bin.mime || 'application/octet-stream' });
          }
        };
      }
    };

    const book: ChmBook = {
      id: archiveId,
      type: 'novel',
      format: 'chm',
      title: title || fallbackTitle,
      cover,
      coverBlob,
      chapters: finalChapters,
      ...(Object.keys(epubStyleSheets).length > 0 ? { epubStyleSheets } : {}),
      pageCount: finalChapters.length,
      chmOutline: finalOutline,
      chmLoadChapters: isLazy ? loadChapters : null,
      zipContent,
      sourceDispose: () => {
        rawTextCache.clear();
        return safeClose();
      }
    };

    if (isLazy) {
      const initialIndex = Math.max(0, Math.min(chapters.length - 1, Math.trunc(Number(options.initialChapterIndex) || 0)));
      await hydrateChmChapterWindow(book, initialIndex);
    }

    return book;
  } catch (err) {
    if (coverUrl?.startsWith('blob:')) URL.revokeObjectURL(coverUrl);
    await safeClose();
    throw err;
  } finally {
    if (options.metadataOnly) {
      await safeClose();
    }
  }
}

export async function parseChmFileLazy(
  file: (Blob & { name?: string }) | null | undefined,
  options: ChmParseOptions = {}
): Promise<ChmBook> {
  if (options.nativePath && canUseNativeChm()) {
    return await parseChmNativeArchive(options.nativePath, {
      ...options,
      name: options.name || file?.name
    });
  }
  throw new NativeBridgeError(
    NativeErrorCode.UNSUPPORTED,
    'CHM 格式仅支持在 Tauri 原生环境中解析 (NATIVE_UNSUPPORTED)',
    { feature: 'chm' }
  );
}
