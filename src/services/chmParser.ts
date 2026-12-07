/* ============================================================================
   HOMURA · CHM 懒加载解析器
   ----------------------------------------------------------------------------
   通过原生通道读取 CHM：小/中型文档分批全量读取并净化，超大型文档先构建轻量章节
   列表并预加载首读窗口，其余章节随翻页按需拉取，兼顾开书速度与内存占用。
   ========================================================================== */

import type { Book, ChapterItem } from '../types.ts';
import { NativeBridgeError, NativeErrorCode } from './nativeRuntime.ts';
import { sanitizeElement } from './sanitize.ts';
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

export interface ChmChapterItem extends ChapterItem {
  sourcePath: string;
  title: string;
  htmlContent: string;
  chmLazy: boolean;
}

export interface ChmBook extends Book {
  format: 'chm';
  type: 'novel';
  chapters: ChmChapterItem[] | null;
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

export function sanitizeChmHtml(
  rawHtml: string,
  sourcePath: string,
  options: SanitizeChmHtmlOptions = {}
): string {
  const cleanedRaw = String(rawHtml || '').replace(/^\uFEFF/, '');
  if (!cleanedRaw) return '';

  const htmlPathMap = options.htmlPathMap ?? new Map<string, string>();
  const imagePathMap = options.imagePathMap ?? new Map<string, string>();

  const dom = new DOMParser().parseFromString(cleanedRaw, 'text/html');
  if (!dom.body) return '';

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

  sanitizeElement(dom.body, { preserveStyles: false });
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

  return { htmlPathMap, imagePathMap };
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
    const { htmlPathMap, imagePathMap } = buildEntryMaps(opened);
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

    const chapters: ChmChapterItem[] = plan.chapters.map((ch) => ({
      title: ch.title,
      sourcePath: ch.path,
      htmlContent: '',
      chmLazy: isLazy
    }));

    const sanitizeOptions: SanitizeChmHtmlOptions = { htmlPathMap, imagePathMap };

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
        chapters[i].htmlContent = sanitizeChmHtml(rawHtml, chapters[i].sourcePath, sanitizeOptions);
      }
      rawTextCache.clear();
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
            chapter.htmlContent = sanitizeChmHtml(rawHtml, chapter.sourcePath, sanitizeOptions);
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
      chapters,
      pageCount: chapters.length,
      chmOutline: plan.outline.length > 0 ? plan.outline : null,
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
