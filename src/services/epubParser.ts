/* ============================================================================
   HOMURA · EPUB 解析核心
   ----------------------------------------------------------------------------
   JSZip 与原生 ZIP 通道只负责提供文本和 Blob，这里统一处理
   container、OPF、spine、漫画判定及正文清洗，保证两条存储后端行为一致。
   ========================================================================== */

import JSZip from 'jszip';
import type { Book } from '../types.ts';
import { openRemoteZip } from './remoteZip.ts';
import { sanitizeEpubHtml, sanitizeShadowEpubHtml } from './sanitize.ts';
import { sanitizeEpubCss } from './epubCss.ts';
import { remapOutlineAfterSplit, splitOversizedShadowChapters } from './shadowSplit.ts';
import { mapEpubOutlineToChapters, mapEpubOutlineToPages, readEpubOutlineFromPackage } from './epubOutline.ts';
import { canUseComputeWorker, isWorkerInfraError, runComputeTask } from './computeWorkerClient.ts';
import { shouldReadEpubAsManga, TEXT_CHAPTER_MIN_LENGTH } from './epubType.ts';
import { isAndroid } from './platform.ts';
import {
  archiveFallbackSizeError,
  clearNativeArchiveBookCache,
  closeNativeArchive,
  openNativeDocument,
  readNativePageBlob,
  readNativeTextBatch,
  shouldFallbackNativeArchive
} from './nativeArchive.ts';

const NATIVE_TEXT_BATCH_SIZE = 128;
// 导入时只抽样 spine 与封面；采样贴近判型阈值时再回退全量解析。
const METADATA_SAMPLE_LIMIT = 10;
const METADATA_MIN_SAMPLE = 8;
const METADATA_COVER_SCAN_PAGES = 4;
const LARGE_BLOB_ZIP_THRESHOLD_BYTES = 64 * 1024 * 1024;
const WORKER_BLOB_ZIP_THRESHOLD_BYTES = 2 * 1024 * 1024;
const WORKER_EPUB_CSS_THRESHOLD_CHARS = 16_384;

/** EPUB 存档适配层：JSZip 与原生 ZIP 同构 */
export interface EpubArchive {
  kind: 'jszip' | 'native' | 'remote';
  zipContent?: Pick<JSZip, 'file'> | import('./remoteZip.ts').RemoteZip;
  archiveId?: string;
  nativeArchivePath?: string;
  entryIndexByPath?: Map<string, number>;
  hasPath(path: string): boolean;
  resolvePath(candidates: string[]): string | null;
  readTexts(paths: string[]): Promise<(string | null)[]>;
  readBlobByPath(path: string): Promise<Blob | null>;
  makePageItem(path: string, url: string | null): Record<string, unknown>;
  bookFields(): Record<string, unknown>;
}

/** 解析出的 OPF 包信息 */
interface EpubPackage {
  parser: DOMParser;
  opfDoc: Document;
  opfPath: string;
  opfDir: string;
  manifest: Record<string, { id: string | null; href: string | null; mediaType: string; properties: string; path?: string }>;
  spine: Array<{ id: string | null; href: string | null; path: string }>;
  navigationPaths: Set<string>;
  bookTitle: string;
  bookAuthor?: string;
}

/** 原生 ZIP 条目 */
interface NativeZipEntry {
  path?: string;
  name?: string;
  index?: number;
  width?: number;
  height?: number;
}

/** 封面字段 */
interface EpubCoverFields {
  cover: string | null;
  coverBlob: Blob | null;
  coverNative: { archivePath?: string; entryPath?: string } | null;
}

function resolveRelativePath(basePath: string, relativePath: string) {
  const baseDir = basePath.includes('/') ? basePath.substring(0, basePath.lastIndexOf('/') + 1) : '';
  const stack = baseDir.split('/').filter(Boolean);
  const parts = relativePath.split('/');
  for (const part of parts) {
    if (part === '..') stack.pop();
    else if (part !== '.' && part !== '') stack.push(part);
  }
  return stack.join('/');
}

function safeDecodePath(path: string) {
  try {
    return decodeURIComponent(path);
  } catch (err) {
    return path;
  }
}

export function makeEpubId() {
  return 'epub_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
}

export function epubTitleFromFileName(name: unknown) {
  return String(name || 'book.epub').replace(/(\.kepub)?\.epub$/i, '');
}

const NATIVE_MANGA_MANIFEST_VERSION = 2;

// 漫画页清单保存页序、已知尺寸、自带目录与按条目名重建页序所需的信息：
// 原生通道用 ZIP 条目索引取图；区间读取（原位入库）仅在显式允许时用条目名重建页序。
export function createNativeMangaManifest(
  book: Book | null | undefined,
  options: { allowZipEntries?: boolean } = {}
) {
  if (book?.type !== 'manga' || (book?.format !== 'epub' && book?.format !== 'cbz')) return null;
  const allowZipEntries = options.allowZipEntries === true;
  const pageItems = (book.pageItems || []) as Array<{
    nativeIndex?: number;
    imageWidth?: number;
    imageHeight?: number;
    zipEntry?: { name?: string };
  }>;
  const items: { index: number; width: number; height: number }[] = [];
  const entries: string[] = [];
  for (const item of pageItems) {
    if (Number.isInteger(item?.nativeIndex)) {
      items.push({
        index: item.nativeIndex as number,
        width: Math.max(0, Number(item.imageWidth) || 0),
        height: Math.max(0, Number(item.imageHeight) || 0)
      });
      continue;
    }
    const name = item?.zipEntry?.name;
    if (!allowZipEntries || typeof name !== 'string' || !name) return null;
    entries.push(name);
  }
  const pageCount = items.length > 0 ? items.length : entries.length;
  if (pageCount === 0 || (items.length > 0 && entries.length > 0)) return null;
  const toc = (book.toc || [])
    .filter(entry => typeof entry?.title === 'string'
      && entry.title.length > 0
      && (entry.pageIndex === null || Number.isInteger(entry.pageIndex)))
    .map(entry => ({
      title: String(entry.title).slice(0, 200),
      pageIndex: entry.pageIndex === null
        ? null
        : Math.max(0, Math.min(pageCount - 1, Number(entry.pageIndex) || 0)),
      depth: Math.max(0, Math.min(8, Number(entry.depth) || 0))
    }));
  return {
    version: NATIVE_MANGA_MANIFEST_VERSION,
    pageCount,
    ...(entries.length > 0
      ? { mode: 'zip' as const, entries }
      : { mode: 'native' as const, items }),
    ...(toc.length > 0 ? { toc } : {})
  };
}

export function isNativeMangaManifestValid(manifest: unknown, expectedMode?: 'native' | 'zip') {
  const m = manifest as {
    version?: number;
    mode?: string;
    items?: Array<{ index?: number }>;
    entries?: unknown[];
    pageCount?: number;
    toc?: unknown;
  } | null | undefined;
  if (m?.version !== NATIVE_MANGA_MANIFEST_VERSION) return false;
  if (m.mode !== 'zip' && m.mode !== 'native') return false;
  if (expectedMode && m.mode !== expectedMode) return false;
  if (m.mode === 'zip') {
    if (!Array.isArray(m.entries) || m.entries.length === 0) return false;
    if (!m.entries.every(entry => typeof entry === 'string' && entry.length > 0)) return false;
    if (m.pageCount !== m.entries.length) return false;
  } else {
    if (!Array.isArray(m.items) || m.items.length === 0) return false;
    if (!m.items.every((item) => Number.isInteger(item?.index) && (item.index as number) >= 0)) return false;
    if (m.pageCount !== m.items.length) return false;
  }
  if (m.toc === undefined) return true;
  const pageCount = m.pageCount as number;
  return Array.isArray(m.toc) && m.toc.every((entry) => {
    const item = entry as { title?: unknown; pageIndex?: unknown; depth?: unknown } | null | undefined;
    if (!item || typeof item.title !== 'string' || item.title.length === 0) return false;
    const validPage = item.pageIndex === null
      || (Number.isInteger(item.pageIndex) && (item.pageIndex as number) >= 0 && (item.pageIndex as number) < pageCount);
    const validDepth = Number.isInteger(item.depth) && (item.depth as number) >= 0;
    return validPage && validDepth;
  });
}

async function readNativeTexts(archiveId: string, paths: string[], entryIndexByPath: Map<string, number>) {
  const textByPath = new Map<string, string>();
  const validPaths = paths.filter((path) => entryIndexByPath.has(path));

  const readBatch = async (batch: string[]) => {
    if (batch.length === 0) return;
    const entries = await readNativeTextBatch(archiveId, batch);
    for (const entry of entries) {
      if (entry?.path) textByPath.set(entry.path, stripUtf8Bom(entry.text));
    }
    const missing = batch.filter((path) => !textByPath.has(path));
    // Kotlin 单次最多返回 32MB 文本；被总量截断时递归拆批补读，
    // 单个条目仍读不到才视为缺失，避免长篇小说后半段静默消失。
    if (missing.length === 0 || batch.length === 1) return;
    const middle = Math.ceil(missing.length / 2);
    await readBatch(missing.slice(0, middle));
    await readBatch(missing.slice(middle));
  };

  for (let start = 0; start < validPaths.length; start += NATIVE_TEXT_BATCH_SIZE) {
    await readBatch(validPaths.slice(start, start + NATIVE_TEXT_BATCH_SIZE));
  }
  return paths.map((path: string) => textByPath.has(path) ? (textByPath.get(path) ?? null) : null);
}

export async function createJsZipEpubArchive(file: Blob): Promise<EpubArchive> {
  const zip = new JSZip();
  const zipContent = await zip.loadAsync(file);
  const lowerPathMap = new Map<string, string>();
  zipContent.forEach((relPath, entry) => {
    if (!entry.dir) {
      const key = relPath.toLowerCase();
      if (!lowerPathMap.has(key)) lowerPathMap.set(key, relPath);
    }
  });
  const resolveSingle = (candidate: string) => {
    if (!candidate) return null;
    if (zipContent.file(candidate)) return candidate;
    return lowerPathMap.get(candidate.toLowerCase()) || null;
  };

  return {
    kind: 'jszip',
    zipContent,
    hasPath(path: string) {
      return !!resolveSingle(path);
    },
    resolvePath(candidates: string[]) {
      for (const candidate of candidates) {
        const hit = resolveSingle(candidate);
        if (hit) return hit;
      }
      return null;
    },
    async readTexts(paths: string[]) {
      const texts: (string | null)[] = [];
      for (const path of paths) {
        const entry = zipContent.file(path);
        if (!entry) {
          texts.push(null);
          continue;
        }
        try {
          texts.push(stripUtf8Bom(await entry.async('text')));
        } catch (err) {
          texts.push(null);
        }
      }
      return texts;
    },
    async readBlobByPath(path: string) {
      const entry = zipContent.file(path);
      return entry ? entry.async('blob') : null;
    },
    makePageItem(path: string, url: string | null) {
      return {
        zipEntry: zipContent.file(path),
        url
      };
    },
    bookFields() {
      return { zipContent };
    }
  };
}

interface EpubParseOptions {
  id?: string;
  name?: string;
  archiveSize?: number;
  fallbackTitle?: string;
  metadataOnly?: boolean;
  forImport?: boolean;
  scanDimensions?: boolean;
  nativePath?: string;
  loadFallbackFile?: () => unknown | Promise<unknown>;
  markZipPaths?: boolean;
  [key: string]: unknown;
}

export async function createNativeEpubArchive(nativePath: string, options: EpubParseOptions = {}): Promise<EpubArchive> {
  const archiveId = options.id;
  if (!archiveId) throw new Error('原生 EPUB 缺少书籍 ID');

  const opened = await openNativeDocument(archiveId, nativePath, {
    scanDimensions: !options.metadataOnly && !options.forImport && options.scanDimensions !== false
  });
  const entries = Array.isArray(opened?.entries) ? (opened.entries as NativeZipEntry[]) : [];
  if (entries.length === 0) throw new Error('原生 EPUB 没有可读取的条目');

  const entryIndexByPath = new Map<string, number>();
  const entryByPath = new Map<string, NativeZipEntry>();
  const lowerPathMap = new Map<string, string>();
  for (const entry of entries) {
    const path = entry?.path || entry?.name;
    if (!path) continue;
    entryByPath.set(path, entry);
    if (Number.isInteger(entry.index) && typeof entry.index === 'number') {
      entryIndexByPath.set(path, entry.index);
      const lower = path.toLowerCase();
      if (!lowerPathMap.has(lower)) lowerPathMap.set(lower, path);
    }
  }

  const resolveSingle = (path: string) => {
    if (!path) return null;
    if (entryIndexByPath.has(path)) return path;
    return lowerPathMap.get(path.toLowerCase()) || null;
  };
  const hasPath = (path: string) => !!resolveSingle(path);

  return {
    kind: 'native',
    archiveId,
    nativeArchivePath: nativePath,
    entryIndexByPath,
    hasPath,
    resolvePath(candidates: string[]) {
      for (const candidate of candidates) {
        const hit = resolveSingle(candidate);
        if (hit) return hit;
      }
      return null;
    },
    async readTexts(paths: string[]) {
      return readNativeTexts(archiveId, paths, entryIndexByPath);
    },
    async readBlobByPath(path: string) {
      const index = entryIndexByPath.get(path);
      if (!Number.isInteger(index) || typeof index !== 'number') return null;
      const page = await readNativePageBlob(archiveId, index);
      return page.blob;
    },
    makePageItem(path: string, url: string | null) {
      const index = entryIndexByPath.get(path);
      const entry = entryByPath.get(path);
      if (!Number.isInteger(index) || typeof index !== 'number') throw new Error('原生 EPUB 图片索引缺失');
      const item: {
        nativeArchiveId: string;
        nativeArchivePath: string;
        nativeArchiveMode: string;
        nativeIndex: number;
        url: string | null;
        imageWidth?: number;
        imageHeight?: number;
      } = {
        nativeArchiveId: archiveId,
        nativeArchivePath: nativePath,
        nativeArchiveMode: 'document',
        nativeIndex: index,
        url
      };
      if (entry && (entry.width as number) > 0 && (entry.height as number) > 0) {
        item.imageWidth = entry.width;
        item.imageHeight = entry.height;
      }
      return item;
    },
    bookFields() {
      return {
        nativeArchiveId: archiveId,
        nativeArchivePath: nativePath,
        nativeArchiveMode: 'document',
        nativeEntryIndexByPath: entryIndexByPath
      };
    }
  };
}

async function readEpubCover(archive: EpubArchive, path: string | null): Promise<EpubCoverFields> {
  if (!path) return { cover: null, coverBlob: null, coverNative: null };
  const coverBlob = await archive.readBlobByPath(path);
  if (!coverBlob) throw new Error('无法读取 EPUB 封面图');
  return {
    cover: URL.createObjectURL(coverBlob),
    coverBlob,
    coverNative: archive.kind === 'native' && archive.nativeArchivePath && path
      ? { archivePath: archive.nativeArchivePath, entryPath: path }
      : null
  };
}

function elementsByLocalName(root: Document | Element | null | undefined, localName: string): Element[] {
  if (!root) return [];
  const target = localName.toLowerCase();
  if (typeof root.getElementsByTagNameNS === 'function') {
    const found = Array.from(root.getElementsByTagNameNS('*', localName));
    if (found.length) return found;
  }
  return Array.from(root.getElementsByTagName('*')).filter(el => (el.localName || el.tagName).toLowerCase() === target);
}

// HTML5 的 text/html 解析器不会闭合非空元素的 XHTML 自闭合写法（如 <a id="p-001"/>、
// <div class="spacer"/>、<span/>），日轻 EPUB3 / KEPUB 中大量存在此类标签，直接解析会导致后续正文被吞进该标签内。
const NON_VOID_SELF_CLOSING_RE = /<(a|abbr|address|article|aside|b|blockquote|cite|code|dd|del|details|dfn|div|dl|dt|em|figcaption|figure|font|footer|h[1-6]|header|i|ins|kbd|li|main|mark|nav|ol|p|pre|q|rb|rp|rt|rtc|ruby|s|samp|section|small|span|strike|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|time|tr|tt|u|ul|var)\b((?:[^<>"']|"[^"]*"|'[^']*')*?)\/\s*>/gi;

function stripUtf8Bom(text: string): string {
  return text.replace(/^\uFEFF/, '');
}

function expandNonVoidSelfClosingTags(rawHtml: string) {
  return stripUtf8Bom(rawHtml).replace(NON_VOID_SELF_CLOSING_RE, '<$1$2></$1>');
}

function parseEpubPackage(parser: DOMParser, xml: string, label: string): Document {
  const normalized = xml.replace(/^[\uFEFF\s]+/, '');
  const doc = parser.parseFromString(normalized, 'text/xml');
  if (doc.querySelector('parsererror')) throw new Error(`${label}格式无效`);
  return doc;
}

async function readEpubPackage(archive: EpubArchive, fallbackTitle: string): Promise<EpubPackage> {
  const parser = new DOMParser();

  const [containerXml] = await archive.readTexts(['META-INF/container.xml']);
  if (!containerXml) throw new Error('缺少 META-INF/container.xml');

  const containerDoc = parseEpubPackage(parser, containerXml, 'EPUB container');
  const rootfileEl = elementsByLocalName(containerDoc, 'rootfile')[0];
  const declaredOpfPath = rootfileEl?.getAttribute('full-path') || 'content.opf';
  const opfCandidates = [declaredOpfPath];
  try {
    const decodedOpfPath = decodeURIComponent(declaredOpfPath);
    if (decodedOpfPath !== declaredOpfPath) opfCandidates.push(decodedOpfPath);
  } catch (err) {}
  const opfPath = archive.resolvePath(opfCandidates);
  if (!opfPath) throw new Error('未找到 OPF 配置文件');

  const [opfText] = await archive.readTexts([opfPath]);
  if (!opfText) throw new Error('无法读取 OPF 配置文件');
  const opfDoc = parseEpubPackage(parser, opfText, 'EPUB OPF');
  const opfDir = opfPath.includes('/') ? opfPath.substring(0, opfPath.lastIndexOf('/') + 1) : '';

  const titleEl = opfDoc.getElementsByTagNameNS(
    'http://purl.org/dc/elements/1.1/',
    'title'
  )[0]
    || opfDoc.getElementsByTagName('dc:title')[0]
    || elementsByLocalName(opfDoc, 'title')[0];
  const parsedTitle = titleEl?.textContent?.trim();
  const metadata = elementsByLocalName(opfDoc, 'metadata')[0];
  const creators = [...new Set(elementsByLocalName(metadata, 'creator')
    .map(node => node.textContent?.trim())
    .filter(Boolean))].join('、');
  const bookAuthor = Array.from(creators).slice(0, 500).join('') || undefined;

  const manifest: EpubPackage['manifest'] = {};
  const navigationPaths = new Set<string>();
  const manifestEl = elementsByLocalName(opfDoc, 'manifest')[0] || opfDoc;
  elementsByLocalName(manifestEl, 'item').forEach((item) => {
    const itemId = item.getAttribute('id');
    if (!itemId) return;
    manifest[itemId] = {
      id: itemId,
      href: item.getAttribute('href'),
      mediaType: item.getAttribute('media-type') || '',
      properties: item.getAttribute('properties') || ''
    };
    if (manifest[itemId].properties.split(/\s+/).includes('nav')) {
      const path = manifestPath(archive, opfPath, manifest[itemId]);
      if (path) navigationPaths.add(path);
    }
  });

  const spine: Array<{ id: string | null; href: string | null; path: string }> = [];
  const spineEl = elementsByLocalName(opfDoc, 'spine')[0] || opfDoc;
  elementsByLocalName(spineEl, 'itemref').forEach((ref) => {
    const itemId = ref.getAttribute('idref');
    const item = itemId ? manifest[itemId] : undefined;
    if (!item?.href) return;
    const rawHref = item.href.split('#')[0];
    const cleanHref = safeDecodePath(rawHref);
    const resolvedPath = resolveRelativePath(opfPath, cleanHref);
    const rawResolvedPath = resolveRelativePath(opfPath, rawHref);
    const path = archive.resolvePath([resolvedPath, rawResolvedPath, opfDir + cleanHref, item.href, rawHref]);
    if (path) spine.push({ id: itemId, href: item.href, path });
  });

  return {
    parser,
    opfDoc,
    opfPath,
    opfDir,
    manifest,
    spine,
    navigationPaths,
    bookTitle: parsedTitle || fallbackTitle,
    bookAuthor
  };
}

function manifestPath(archive: EpubArchive, opfPath: string, item: { href?: string | null } | null | undefined) {
  if (!item?.href) return null;
  const rawHref = (item.href as string).split('#')[0];
  const cleanHref = safeDecodePath(rawHref);
  return archive.resolvePath([
    resolveRelativePath(opfPath, cleanHref),
    resolveRelativePath(opfPath, rawHref),
    item.href,
    rawHref
  ]);
}

function isImageItem(item: { mediaType?: string } | null | undefined, path = '') {
  return /^image\//i.test(item?.mediaType || '')
    || /\.(jpe?g|jfif|png|webp|gif|avif|bmp|svg)$/i.test(path);
}

const IMAGE_WRAPPER_TAGS = new Set(['a', 'center', 'div', 'figure', 'g', 'main', 'p', 'section', 'span', 'svg']);

function hasPlainImageWrapper(body: HTMLElement | null) {
  const image = body?.querySelector('img[data-zip-path], svg image[data-zip-path]');
  if (!image) return false;
  let parent = image.parentElement;
  while (parent && parent !== body && IMAGE_WRAPPER_TAGS.has(parent.localName)) {
    parent = parent.parentElement;
  }
  return parent === body;
}

function extractPageImages(archive: EpubArchive, parser: DOMParser, rawHtml: string, pagePath: string, options: EpubParseOptions = {}) {
  const htmlDoc = parser.parseFromString(expandNonVoidSelfClosingTags(rawHtml), 'text/html');
  const imgs = htmlDoc.querySelectorAll('img, image');
  const imagePaths: string[] = [];
  const seenInCurrentPage = new Set<string>();

  for (const img of imgs) {
    // 清除 EPUB 原文里伪造的内部属性，只信任由解析器解析出的压缩包路径。
    if (options.markZipPaths) img.removeAttribute('data-zip-path');
    const srcAttr = img.getAttribute('src') || img.getAttribute('xlink:href') || img.getAttribute('href');
    if (!srcAttr || srcAttr.startsWith('http') || srcAttr.startsWith('data:')) continue;

    const rawSrc = srcAttr.split('#')[0];
    const cleanSrc = safeDecodePath(rawSrc);
    const resolved = resolveRelativePath(pagePath, cleanSrc);
    const rawResolved = resolveRelativePath(pagePath, rawSrc);
    const imagePath = archive.resolvePath([resolved, rawResolved, cleanSrc, rawSrc]);
    if (!imagePath) continue;

    if (options.markZipPaths) img.setAttribute('data-zip-path', imagePath);
    if (!seenInCurrentPage.has(imagePath)) {
      seenInCurrentPage.add(imagePath);
      imagePaths.push(imagePath);
    }
  }

  return {
    htmlDoc,
    plainText: (htmlDoc.body?.textContent || '').trim(),
    imagePaths
  };
}

function selectSampleIndices(length: number, limit: number) {
  if (length <= 0) return [];
  if (length <= limit) return Array.from({ length }, (_, index) => index);

  const indices = new Set([0, Math.floor((length - 1) / 2), length - 1]);
  for (let index = 0; index < limit; index++) {
    indices.add(Math.round(index * (length - 1) / (limit - 1)));
  }
  return [...indices].sort((a, b) => a - b);
}

async function readOpfCoverPath(archive: EpubArchive, pkg: EpubPackage) {
  const candidates: Array<{ path?: string; mediaType?: string; href?: string | null; id?: string | null; properties?: string }> = [];
  const entries = Object.values(pkg.manifest) as Array<{ properties?: string } & Record<string, unknown>>;
  const coverImage = entries.find(item => (
    /(?:^|\s)cover-image(?:\s|$)/i.test(item.properties || '')
    && isImageItem(item as { mediaType?: string })
  ));
  if (coverImage) candidates.push(coverImage);

  const coverMeta = elementsByLocalName(pkg.opfDoc, 'meta')
    .find(meta => (meta.getAttribute('name') || '').toLowerCase() === 'cover');
  const metaId = coverMeta?.getAttribute('content');
  if (metaId && pkg.manifest[metaId]) candidates.push(pkg.manifest[metaId]);

  const guideCover = elementsByLocalName(pkg.opfDoc, 'reference')
    .find(ref => (ref.getAttribute('type') || '').toLowerCase() === 'cover');
  const guideHref = guideCover?.getAttribute('href');
  if (guideHref) {
    const rawHref = guideHref.split('#')[0];
    const cleanHref = safeDecodePath(rawHref);
    const fullPath = resolveRelativePath(pkg.opfPath, cleanHref);
    const path = archive.resolvePath([fullPath, rawHref, cleanHref]);
    if (path) candidates.push({ path, mediaType: '' });
  }

  for (const candidate of candidates) {
    const path = candidate.path || manifestPath(archive, pkg.opfPath, candidate);
    if (!path) continue;
    if (isImageItem(candidate, path)) return path;

    const [html] = await archive.readTexts([path]);
    if (!html) continue;
    const { imagePaths } = extractPageImages(archive, pkg.parser, html, path);
    if (imagePaths.length > 0) return imagePaths[0];
  }
  return null;
}

function metadataSampleNeedsFullParse({
  spineCount,
  sampledCount,
  missingCount,
  chapterCount,
  textChapterCount,
  imageHeavyChapterCount,
  imageCount,
  totalTextLength,
  maxChapterTextLength
}: { spineCount: number; sampledCount: number; missingCount: number; chapterCount: number; textChapterCount: number; imageHeavyChapterCount: number; imageCount: number; totalTextLength: number; maxChapterTextLength: number }) {
  if (chapterCount === 0 || missingCount > 0) return true;
  if (sampledCount < Math.min(METADATA_MIN_SAMPLE, spineCount)) return true;

  const textRatio = textChapterCount / chapterCount;
  const imageRatio = imageHeavyChapterCount / chapterCount;
  const isManga = shouldReadEpubAsManga({
    chapterCount,
    textChapterCount,
    imageHeavyChapterCount,
    imageCount,
    totalTextLength,
    maxChapterTextLength
  });

  // 采样比例贴近判型阈值时，宁可多解析一次，也不要让轻小说只剩彩插。
  if (textRatio >= 0.08 && textRatio <= 0.22 && imageRatio >= 0.30 && imageRatio <= 0.60) {
    return true;
  }
  if (isManga && textRatio >= 0.06 && imageRatio <= 0.55) return true;
  if (!isManga && textRatio <= 0.22 && totalTextLength < 2000 && maxChapterTextLength < 600) return true;
  return false;
}

async function parseEpubMetadata(archive: EpubArchive, pkg: EpubPackage, id: string, completeManga = false) {
  const spine = pkg.spine.filter(item => !pkg.navigationPaths.has(item.path));
  const sampleIndices = selectSampleIndices(spine.length, METADATA_SAMPLE_LIMIT);
  const coverIndices = Array.from(
    { length: Math.min(METADATA_COVER_SCAN_PAGES, spine.length) },
    (_, index) => index
  );
  const readIndices = [...new Set([...coverIndices, ...sampleIndices])].sort((a, b) => a - b);
  const rawHtmls = await archive.readTexts(readIndices.map(index => spine[index].path));
  const rawByIndex = new Map(readIndices.map((index, position) => [index, rawHtmls[position]]));

  let sampledCount = 0;
  let missingCount = 0;
  let chapterCount = 0;
  let textChapterCount = 0;
  let imageHeavyChapterCount = 0;
  let sampledImageTotal = 0;
  let totalTextLength = 0;
  let maxChapterTextLength = 0;
  const sampledImagePaths = new Set<string>();

  for (const index of sampleIndices) {
    const rawHtml = rawByIndex.get(index);
    if (rawHtml === null || rawHtml === undefined) {
      missingCount++;
      continue;
    }
    sampledCount++;
    const page = extractPageImages(archive, pkg.parser, rawHtml, spine[index].path);
    const bodyHtml = page.htmlDoc.body ? page.htmlDoc.body.innerHTML : rawHtml;
    if (bodyHtml.trim().length === 0) continue;
    chapterCount++;
    totalTextLength += page.plainText.length;
    if (page.plainText.length > maxChapterTextLength) maxChapterTextLength = page.plainText.length;
    if (page.plainText.length >= TEXT_CHAPTER_MIN_LENGTH) textChapterCount++;
    if (page.imagePaths.length > 0 && page.plainText.length < TEXT_CHAPTER_MIN_LENGTH) {
      imageHeavyChapterCount++;
      sampledImageTotal += page.imagePaths.length;
      page.imagePaths.forEach(path => sampledImagePaths.add(path));
    }
  }

  const sample = {
    spineCount: spine.length,
    sampledCount,
    missingCount,
    chapterCount,
    textChapterCount,
    imageHeavyChapterCount,
    imageCount: sampledImagePaths.size,
    totalTextLength,
    maxChapterTextLength
  };
  const isManga = shouldReadEpubAsManga(sample);
  if ((completeManga && isManga) || metadataSampleNeedsFullParse(sample)) {
    return {
      id,
      title: pkg.bookTitle,
      author: pkg.bookAuthor,
      metadataOnly: true,
      needsFullParse: true
    };
  }

  const manifestImageCount = Object.values(pkg.manifest).filter(item => isImageItem(item)).length;
  const sampledImageRatio = imageHeavyChapterCount > 0
    ? sampledImageTotal / imageHeavyChapterCount
    : 0;
  const estimatedMangaPages = Math.round(sampledImageRatio * spine.length);

  let coverPath = await readOpfCoverPath(archive, pkg);
  let fallbackCoverPath: string | null = null;
  for (const index of coverIndices) {
    const rawHtml = rawByIndex.get(index);
    if (!rawHtml) continue;
    const page = extractPageImages(archive, pkg.parser, rawHtml, spine[index].path);
    if (page.imagePaths.length > 0) {
      fallbackCoverPath = page.imagePaths[0];
      break;
    }
  }
  if (!coverPath) coverPath = fallbackCoverPath;

  let coverFields: EpubCoverFields = { cover: null, coverBlob: null, coverNative: null };
  if (coverPath) {
    try {
      coverFields = await readEpubCover(archive, coverPath);
    } catch (err) {
      if (archive.kind === 'native' && !shouldFallbackNativeArchive(err)) throw err;
      console.warn('[HOMURA] OPF 封面读取失败，尝试首个页面图片', err);
      if (fallbackCoverPath && fallbackCoverPath !== coverPath) {
        try {
          coverFields = await readEpubCover(archive, fallbackCoverPath);
        } catch (fallbackError) {
          if (archive.kind === 'native' && !shouldFallbackNativeArchive(fallbackError)) throw fallbackError;
          console.warn('[HOMURA] EPUB 封面读取失败', fallbackError);
        }
      }
    }
  }

  return {
    id,
    type: isManga ? 'manga' : 'epub',
    format: 'epub',
    title: pkg.bookTitle,
    author: pkg.bookAuthor,
    ...coverFields,
    chapters: null,
    pageItems: null,
    pageCount: isManga
      ? Math.max(1, manifestImageCount, estimatedMangaPages)
      : Math.max(1, pkg.spine.length),
    metadataOnly: true,
    ...archive.bookFields()
  };
}

async function parseEpubFull(archive: EpubArchive, pkg: EpubPackage, id: string) {
  const { parser } = pkg;
  const spine = [...pkg.spine];
  const originalSpinePaths = spine.map(item => item.path);
  const includedPaths = new Set(spine.map(item => item.path));
  const linkedDocuments = new Set(Object.values(pkg.manifest)
    .filter(item => /(?:xhtml|html)/i.test(item.mediaType || ''))
    .map(item => manifestPath(archive, pkg.opfPath, item))
    .filter((path): path is string => !!path));
  const lazyMangaPaths: string[] = [];
  const pageIndexByDocPath = new Map<string, number>();
  const pageIndexByImagePath = new Map<string, number>();
  const seenGlobalPaths = new Set<string>();
  const referencedCssPaths = new Set<string>();
  const deferImageWrappers = isAndroid && archive.kind === 'native';
  type SpineItem = EpubPackage['spine'][number];
  type Chapter = {
    title: string;
    htmlContent: string;
    shadowHtml: string;
    sourcePath: string;
    stylePaths?: string[];
    inlineStyles?: string[];
  };
  const chapterCandidates: Array<Chapter | SpineItem> = [];
  let navigationChapterCount = 0;
  let imageHeavyCount = 0;
  let textChapterCount = 0;
  let totalTextLength = 0;
  let maxChapterTextLength = 0;

  function buildChapter(htmlDoc: Document, rawHtml: string, item: SpineItem): Chapter | null {
    const chapterHeading = htmlDoc.body?.querySelector('h1, h2, h3')?.textContent?.trim()
      || htmlDoc.querySelector('title')?.textContent?.trim()
      || (item.href || item.path).split('/').pop()!.replace(/\.[^.]+$/, '');
    htmlDoc.body?.querySelectorAll('a[name]').forEach(anchor => {
      if (!anchor.id) anchor.id = anchor.getAttribute('name') || '';
    });
    if (htmlDoc.body?.id) {
      const marker = htmlDoc.createElement('span');
      marker.id = htmlDoc.body.id;
      htmlDoc.body.prepend(marker);
    }
    // 收集章节引用的外部样式表与内联 <style>，供 Shadow DOM 还原原书排版。
    const chapterStylePaths: string[] = [];
    const seenChapterCss = new Set<string>();
    htmlDoc.querySelectorAll('link[href]').forEach(link => {
      const rel = (link.getAttribute('rel') || '').toLowerCase();
      const type = (link.getAttribute('type') || '').toLowerCase();
      if (!rel.split(/\s+/).includes('stylesheet') && type !== 'text/css') return;
      const href = (link.getAttribute('href') || '').trim();
      if (!href || /^[a-z][a-z\d+.-]*:|^\/\//i.test(href)) return;
      const rawHref = href.split(/[?#]/)[0];
      const cleanHref = safeDecodePath(rawHref);
      const cssPath = archive.resolvePath([
        resolveRelativePath(item.path, cleanHref),
        resolveRelativePath(item.path, rawHref),
        cleanHref,
        rawHref
      ]);
      if (!cssPath || seenChapterCss.has(cssPath)) return;
      seenChapterCss.add(cssPath);
      chapterStylePaths.push(cssPath);
      referencedCssPaths.add(cssPath);
    });
    const inlineStyles: string[] = [];
    htmlDoc.querySelectorAll('style').forEach(styleEl => {
      const cleaned = sanitizeEpubCss(styleEl.textContent || '');
      if (cleaned) inlineStyles.push(cleaned);
    });

    const rawBodyHtml = htmlDoc.body ? htmlDoc.body.innerHTML : rawHtml;
    const bodyHtml = sanitizeEpubHtml(rawBodyHtml);
    if (!bodyHtml) return null;
    return {
      title: chapterHeading,
      sourcePath: item.path,
      htmlContent: bodyHtml,
      shadowHtml: sanitizeShadowEpubHtml(rawBodyHtml),
      ...(chapterStylePaths.length ? { stylePaths: chapterStylePaths } : {}),
      ...(inlineStyles.length ? { inlineStyles } : {})
    };
  }

  let rawHtmls: (string | null)[] = [];
  let batchStart = 0;
  let sliceStarted = performance.now();
  for (let index = 0; index < spine.length; index++) {
    if (index - batchStart === rawHtmls.length) {
      batchStart = index;
      const paths = spine.slice(index, index + NATIVE_TEXT_BATCH_SIZE).map(item => item.path);
      rawHtmls = await archive.readTexts(paths);
    }
    if (performance.now() - sliceStarted >= 6) {
      await new Promise(resolve => setTimeout(resolve, 0));
      sliceStarted = performance.now();
    }
    const item = spine[index];
    const rawHtml = rawHtmls[index - batchStart];
    if (!rawHtml) continue;

    const { htmlDoc, plainText, imagePaths: foundPathsInPage } = extractPageImages(
      archive,
      parser,
      rawHtml,
      item.path,
      { markZipPaths: true }
    );
    // 一些 EPUB 将脚注放在 spine 之外；只补读正文实际引用的清单文档。
    htmlDoc.body?.querySelectorAll('a[href]').forEach(link => {
      const href = link.getAttribute('href') || '';
      if (!href || href.startsWith('#') || /^[a-z][a-z\d+.-]*:|^\/\//i.test(href)) return;
      const path = archive.resolvePath([resolveRelativePath(item.path, safeDecodePath(href.split(/[?#]/)[0]))]);
      if (!path || !linkedDocuments.has(path) || includedPaths.has(path)) return;
      includedPaths.add(path);
      spine.push({ id: null, href: path, path });
    });
    // EPUB 目录可能列出数百个章节标题，保留小说目录，但不计入正文和漫画页数。
    if (pkg.navigationPaths.has(item.path)) {
      chapterCandidates.push(item);
      navigationChapterCount++;
      continue;
    }
    totalTextLength += plainText.length;
    if (plainText.length > maxChapterTextLength) maxChapterTextLength = plainText.length;
    if (plainText.length >= TEXT_CHAPTER_MIN_LENGTH) textChapterCount++;
    if (foundPathsInPage.length > 0 && plainText.length < TEXT_CHAPTER_MIN_LENGTH) {
      imageHeavyCount++;
      foundPathsInPage.forEach(path => {
        if (seenGlobalPaths.has(path)) return;
        seenGlobalPaths.add(path);
        pageIndexByImagePath.set(path, lazyMangaPaths.length);
        lazyMangaPaths.push(path);
      });
      // 目录条目通常指向 XHTML 文档，记住该文档首张图片页（含复用已收录图片）才能准确换算页序。
      const docFirstPageIndex = pageIndexByImagePath.get(foundPathsInPage[0]);
      if (docFirstPageIndex !== undefined && !pageIndexByDocPath.has(item.path)) {
        pageIndexByDocPath.set(item.path, docFirstPageIndex);
      }
    }

    // 小说也可能有整页插图，确认不走漫画管道后再清洗这些页面。
    if (deferImageWrappers && !plainText && foundPathsInPage.length && hasPlainImageWrapper(htmlDoc.body)) {
      chapterCandidates.push(item);
      continue;
    }
    const chapter = buildChapter(htmlDoc, rawHtml, item);
    if (chapter) chapterCandidates.push(chapter);
  }

  const isMangaEpub = shouldReadEpubAsManga({
    chapterCount: chapterCandidates.length - navigationChapterCount,
    textChapterCount,
    imageHeavyChapterCount: imageHeavyCount,
    imageCount: lazyMangaPaths.length,
    totalTextLength,
    maxChapterTextLength
  });

  let rawOutline = [] as Awaited<ReturnType<typeof readEpubOutlineFromPackage>>;
  try {
    rawOutline = await readEpubOutlineFromPackage(archive, pkg.opfDoc, pkg.opfPath, pkg.manifest);
  } catch (err) {
    console.warn('[HOMURA] EPUB 多级目录解析失败，回退章节列表', err);
  }

  if (isMangaEpub && lazyMangaPaths.length > 0) {
    const { cover, coverBlob, coverNative } = await readEpubCover(archive, lazyMangaPaths[0]);
    const pageItems = lazyMangaPaths.map((path, index) => (
      archive.makePageItem(path, index === 0 ? cover : null)
    ));
    const toc = mapEpubOutlineToPages(
      rawOutline,
      pageIndexByDocPath,
      originalSpinePaths,
      pageItems.length,
      pageIndexByImagePath
    );

    return {
      id,
      type: 'manga',
      format: 'epub',
      title: pkg.bookTitle,
      author: pkg.bookAuthor,
      cover,
      coverBlob,
      coverNative,
      pageItems,
      pageCount: pageItems.length,
      ...(toc.length > 0 ? { toc } : {}),
      ...archive.bookFields()
    };
  }

  const chapters: Chapter[] = [];
  for (let start = 0; start < chapterCandidates.length; start += NATIVE_TEXT_BATCH_SIZE) {
    const batch = chapterCandidates.slice(start, start + NATIVE_TEXT_BATCH_SIZE);
    const deferred = batch.filter(candidate => 'path' in candidate);
    const texts = deferred.length ? await archive.readTexts(deferred.map(item => item.path)) : [];
    let deferredIndex = 0;
    for (const candidate of batch) {
      if ('sourcePath' in candidate) {
        chapters.push(candidate);
        continue;
      }
      if (performance.now() - sliceStarted >= 6) {
        await new Promise(resolve => setTimeout(resolve, 0));
        sliceStarted = performance.now();
      }
      const rawHtml = texts[deferredIndex++];
      if (!rawHtml) throw new Error('无法重新读取 EPUB 章节');
      const { htmlDoc } = extractPageImages(archive, parser, rawHtml, candidate.path, { markZipPaths: true });
      const chapter = buildChapter(htmlDoc, rawHtml, candidate);
      if (chapter) chapters.push(chapter);
    }
  }
  if (chapters.length === 0) throw new Error('未能提取出有效章节内容');

  // 批量读取并清洗全书去重后的外部 CSS，避免按章重复解析与存储。
  const epubStyleSheets: Record<string, string> = Object.create(null);
  if (referencedCssPaths.size > 0) {
    const cssPaths = Array.from(referencedCssPaths);
    const rawCssTexts = await archive.readTexts(cssPaths);
    const styles = rawCssTexts.map(text => text || '');
    const totalCssChars = styles.reduce((sum, text) => sum + text.length, 0);
    let cleanedStyles: string[];
    if (canUseComputeWorker() && totalCssChars >= WORKER_EPUB_CSS_THRESHOLD_CHARS) {
      try {
        cleanedStyles = await runComputeTask('sanitizeEpubCssBatch', { styles });
      } catch (err) {
        if (!isWorkerInfraError(err)) throw err;
        cleanedStyles = styles.map(style => sanitizeEpubCss(style));
      }
    } else {
      cleanedStyles = styles.map(style => sanitizeEpubCss(style));
    }
    cssPaths.forEach((cssPath, index) => {
      const cleaned = cleanedStyles[index] || '';
      if (cleaned) epubStyleSheets[cssPath] = cleaned;
    });
    for (const chapter of chapters) {
      if (!chapter.stylePaths) continue;
      const validPaths = chapter.stylePaths.filter(path => Boolean(epubStyleSheets[path]));
      if (validPaths.length > 0) chapter.stylePaths = validPaths;
      else delete chapter.stylePaths;
    }
  }

  const opfCoverPath = await readOpfCoverPath(archive, pkg);
  const coverPath = opfCoverPath || lazyMangaPaths[0] || null;
  let coverFields: EpubCoverFields = { cover: null, coverBlob: null, coverNative: null };
  if (coverPath) {
    try {
      coverFields = await readEpubCover(archive, coverPath);
    } catch (err) {
      if (archive.kind === 'native' && !shouldFallbackNativeArchive(err)) throw err;
      console.warn('[HOMURA] EPUB 封面读取失败，回退无封面', err);
      if (lazyMangaPaths[0] && lazyMangaPaths[0] !== coverPath) {
        coverFields = await readEpubCover(archive, lazyMangaPaths[0]).catch(fallbackError => {
          if (archive.kind === 'native' && !shouldFallbackNativeArchive(fallbackError)) throw fallbackError;
          return coverFields;
        });
      }
    }
  }
  const epubFixedLayout = [...elementsByLocalName(pkg.opfDoc, 'meta'), ...elementsByLocalName(pkg.opfDoc, 'itemref')].some(node =>
    (node.getAttribute('property') === 'rendition:layout' && node.textContent?.trim() === 'pre-paginated')
      || (node.getAttribute('properties') || '').split(/\s+/).includes('rendition:layout-pre-paginated'));
  const mappedOutline = mapEpubOutlineToChapters(rawOutline, chapters);
  const splitResult = epubFixedLayout
    ? { chapters, indexRanges: chapters.map((_, i) => ({ start: i, end: i + 1 })), changed: false }
    : splitOversizedShadowChapters(chapters, sanitizeEpubHtml);
  const finalChapters = splitResult.chapters;
  const finalOutline = mappedOutline.length
    ? (splitResult.changed
      ? remapOutlineAfterSplit(mappedOutline, splitResult.indexRanges, finalChapters)
      : mappedOutline)
    : null;
  return {
    id,
    type: 'epub',
    format: 'epub',
    epubFixedLayout,
    title: pkg.bookTitle,
    author: pkg.bookAuthor,
    ...coverFields,
    chapters: finalChapters,
    ...(finalOutline?.length ? { epubOutline: finalOutline } : {}),
    epubStyleSheets,
    pageCount: finalChapters.length,
    ...archive.bookFields()
  };
}

export async function parseEpubArchive(archive: EpubArchive, options: EpubParseOptions = {}) {
  const id = options.id;
  if (!id) throw new Error('EPUB 解析缺少书籍 ID');
  const fallbackTitle = options.fallbackTitle || '未命名 EPUB';
  const pkg = await readEpubPackage(archive, fallbackTitle);
  if (options.metadataOnly) {
    const metadata = await parseEpubMetadata(archive, pkg, id, options.forImport);
    if (!options.forImport || !metadata.needsFullParse) return metadata;
  }
  return parseEpubFull(archive, pkg, id);
}

export async function parseEpubNativeArchive(nativePath: string, options: EpubParseOptions = {}) {
  const id = options.id || makeEpubId();
  const fallbackTitle = epubTitleFromFileName(options.name || 'book.epub');
  try {
    const archive = await createNativeEpubArchive(nativePath, { ...options, id });
    const book = await parseEpubArchive(archive, { ...options, id, fallbackTitle });
    if ((book as { needsFullParse?: boolean } | null)?.needsFullParse) {
      await closeNativeArchive(id).catch(() => {});
    }
    return book;
  } catch (err) {
    await closeNativeArchive(id).catch(() => {});
    await clearNativeArchiveBookCache(id).catch(() => {});
    throw err;
  }
}

// 原生环境优先从 AppData 里的原文件随机读取；允许恢复的失败再回落到 JSZip。
export async function parseEpubFile(file: Blob & { name?: string }, options: EpubParseOptions = {}) {
  const id = options.id || makeEpubId();
  const fallbackTitle = epubTitleFromFileName(options.name || file?.name);
  const archiveSize = Math.max(file?.size || 0, options.archiveSize || 0);

  if (options.nativePath) {
    try {
      return await parseEpubNativeArchive(options.nativePath, {
        ...options,
        id,
        name: options.name || file?.name
      });
    } catch (err) {
      if (!shouldFallbackNativeArchive(err)) throw err;
      const sizeError = archiveFallbackSizeError(archiveSize, true, err);
      if (sizeError) throw sizeError;
      console.warn('[HOMURA] 原生 EPUB 解析失败，回退 JSZip', err);
    }
  }

  const sizeError = archiveFallbackSizeError(archiveSize, !!options.loadFallbackFile);
  if (sizeError) throw sizeError;

  const fallbackFile = (typeof options.loadFallbackFile === 'function'
    ? await options.loadFallbackFile()
    : file) as Blob;

  const chunkedThreshold = canUseComputeWorker()
    ? WORKER_BLOB_ZIP_THRESHOLD_BYTES
    : LARGE_BLOB_ZIP_THRESHOLD_BYTES;

  // 非原生环境下大体积 EPUB 优先走 Blob.slice 分块中央目录读取，避免 JSZip 整包读入内存导致 OOM。
  if (fallbackFile
    && typeof fallbackFile.size === 'number'
    && fallbackFile.size > chunkedThreshold
    && typeof fallbackFile.slice === 'function') {
    try {
      const size = fallbackFile.size;
      const zip = await openRemoteZip({
        size,
        async read(start: number, end: number) {
          const safeStart = Math.max(0, start);
          const safeEnd = Math.min(size, end);
          if (safeStart >= safeEnd) return new Uint8Array(0);
          return new Uint8Array(await fallbackFile.slice(safeStart, safeEnd).arrayBuffer());
        }
      });
      const lowerMap = new Map<string, string>();
      for (const entry of zip.entries) {
        if (!entry.dir) {
          const lower = entry.name.toLowerCase();
          if (!lowerMap.has(lower)) lowerMap.set(lower, entry.name);
        }
      }
      const resolveSingle = (path: string) => (zip.file(path) ? path : lowerMap.get(path.toLowerCase()) || null);
      const rangeArchive: EpubArchive = {
        kind: 'remote',
        zipContent: zip,
        hasPath: path => !!resolveSingle(path),
        resolvePath: paths => {
          for (const path of paths) {
            const hit = resolveSingle(path);
            if (hit) return hit;
          }
          return null;
        },
        async readTexts(paths) {
          const texts: (string | null)[] = [];
          for (const path of paths) {
            const entry = zip.file(path);
            const raw = entry ? await entry.async('text').catch(() => null) : null;
            texts.push(raw === null ? null : stripUtf8Bom(raw));
          }
          return texts;
        },
        readBlobByPath: async path => await zip.file(path)?.async('blob') ?? null,
        makePageItem: (path, url) => ({ zipEntry: zip.file(path), url }),
        bookFields: () => ({ zipContent: zip })
      };
      return await parseEpubArchive(rangeArchive, {
        ...options,
        id,
        fallbackTitle
      });
    } catch (err) {
      if (fallbackFile.size > 256 * 1024 * 1024) throw err;
      console.warn('[HOMURA] EPUB 分块读取失败，回退 JSZip', err);
    }
  }

  const archive = await createJsZipEpubArchive(fallbackFile);
  return parseEpubArchive(archive, { ...options, id, fallbackTitle });
}
