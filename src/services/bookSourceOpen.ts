/* ============================================================================
   HOMURA · Book Source Opener（书籍来源统一打开器）
   ----------------------------------------------------------------------------
   按统一降级链把任意 BookSource 按调用意图（阅读、导入、校验、详情预览、
   远程范围读取）打开为可消费会话的唯一入口模块：
   - 本地文件回退固定顺序：AppData（nativePath）→ 文件句柄（handle）→ OPFS → IDB Blob
   - 原生安全/限额错误（!shouldFallbackNativeArchive）立即终止，绝不静默回退整包解析
   ========================================================================== */

import type { Book, BookMetadata, BookSource, BookTocEntry, PdfOutlineEntry, RangeSource, SourceFileHandle } from '../types.ts';
import { hasStoredBookCover, requestBookCover } from './bookCover.ts';
import { createCoverThumbnail } from './coverThumb.ts';
import {
  createNativeEpubArchive,
  createNativeMangaManifest,
  isNativeMangaManifestValid,
  parseEpubArchive,
  parseEpubNativeArchive,
  type EpubArchive
} from './epubParser.ts';
import { applyManagedNovel } from './managedBook.ts';
import { NATIVE_MOBI_MAX_BYTES } from './mobi.ts';
import {
  archiveFallbackSizeError,
  canUseNativeArchive,
  canUseNativePdf,
  closeNativeArchive,
  ensureNativeArchiveSession,
  openNativePdf,
  readNativePageBlob,
  shouldFallbackNativeArchive
} from './nativeArchive.ts';
import { canUseNativeChm } from './nativeChm.ts';
import { openNativeReferenceSource, readNativeReferenceFile } from './nativeReference.ts';
import { canUseNativeStorage, getNativeFile, openNativeStorageRangeSource } from './nativeStorage.ts';
import { getFile } from './opfs.ts';
import {
  buildImageFolderBooks,
  discardParsedBook,
  isJunkImagePath,
  parseCbzFileLazy,
  parseCbzNativeArchive,
  parseChmFileLazy,
  parseChmNativeArchive,
  parseEpubFileLazy,
  parseMarkdownFile,
  parseMobiFileLazy,
  parseMobiRangeLazy,
  parsePdfFileLazy,
  parseTxtFile
} from './parsers.ts';
import {
  createPdfPageItems,
  destroyPdfDocument,
  LOCAL_RANGE_CHUNK_SIZE,
  LOCAL_RANGE_THRESHOLD_BYTES,
  openPdfDocument,
  openRemotePdfDocument,
  renderPdfCoverBlob
} from './pdf.ts';
import { readPdfOutline } from './pdfOutline.ts';
import { isAndroid } from './platform.ts';
import { releaseReadingResources } from './readingSession.ts';
import { normalizeGDriveBookSource, normalizeOneDriveBookSource, normalizeRemoteBookSource, resolveGDriveAccount, resolveOneDriveAccount, resolveRemoteBookConfig } from './remoteBookSource.ts';
import { GDriveBooksClient } from './gdriveBooks.ts';
import { OneDriveBooksClient } from './onedriveBooks.ts';
import { openRemoteZip, type RemoteZip, type RemoteZipEntry } from './remoteZip.ts';
import { loadSmartArchive } from './smartStorageRuntime.ts';
import { HomuraStore } from './storage.ts';
import { WebDavBooksClient } from './webdavBooks.ts';

const IMAGE_ENTRY = /\.(jpg|jpeg|jfif|png|webp|gif|avif|bmp)$/i;
const MAX_EPUB_TEXT_BYTES = 32 * 1024 * 1024;

function isRangeJunkPath(path: string) {
  return path
    .split(/[\\/]/)
    .some(segment => segment === '__MACOSX' || segment === '.DS_Store' || segment.startsWith('._') || segment.startsWith('.'));
}

function validName(name: string) {
  return typeof name === 'string'
    && !!name.trim()
    && !/[\\/\u0000-\u001f]/.test(name);
}

function basename(path: unknown) {
  return String(path || '').split('/').pop() || 'source';
}

function errorSummary(err: unknown) {
  if (!err) return '未知错误';
  const detail = err as { name?: string; message?: string };
  return detail.name ? `${detail.name}: ${detail.message || ''}` : String(detail.message || err);
}

function logSourceFailures(bookId: string, failures: Array<{ kind?: string; path?: string; error?: unknown }>) {
  if (!failures.length) return;
  console.warn('[HOMURA] 原文件恢复失败明细', {
    bookId,
    failures: failures.map((item) => ({
      kind: item.kind,
      path: item.path || undefined,
      error: errorSummary(item.error)
    }))
  });
}

function makeRestoredFile(blob: Blob, name: string, lastModified: number, type?: string) {
  return new File([blob], name, {
    type: type || blob.type || '',
    lastModified: lastModified || Date.now()
  });
}

function releaseParsedCover(parsed: Book) {
  const cover = parsed?.cover;
  if (!cover || !cover.startsWith('blob:')) return;
  // 漫画 EPUB / CBZ 的第一页与封面共用同一个 Blob URL，不能直接释放。
  if ((parsed.pageItems || []).some((item) => item.url === cover)) return;
  URL.revokeObjectURL(cover);
}

function sourceFailureMessage(source: BookSource, failures: Array<{ kind?: string }>, isFolder: boolean) {
  const kinds = new Set(failures.map((item) => item.kind));
  const hasNative = kinds.has('native') || !!source.nativePath;
  const hasOpfs = kinds.has('opfs') || !!source.opfsPath;
  const hasHandle = kinds.has('handle') || !!source.handle;
  const hasInline = kinds.has('blob') || !!source.blob;
  const subject = isFolder ? '文件夹' : '文件';

  if ((hasNative || hasOpfs) && hasHandle) {
    return `应用内存档和原${subject}均无法读取，请重新导入`;
  }
  if (isAndroid && hasHandle) {
    return `旧版 Android 存档只记录了系统文件句柄，没有保存文件副本，请重新导入该作品`;
  }
  if (hasHandle) {
    return `原${subject}已移动、删除或访问权限失效，请重新导入`;
  }
  if (hasNative || hasOpfs) {
    return `应用内本地存档读取失败，请重新导入该作品`;
  }
  if (hasInline) {
    return `本地存档中的原${subject}已损坏，请重新导入该作品`;
  }
  return `本地存档中的原${subject}不存在，请重新导入该作品`;
}

export async function ensureReadPermission(handle: SourceFileHandle): Promise<boolean> {
  try {
    const opts = { mode: 'read' };
    if (await handle.queryPermission?.(opts) === 'granted') return true;
    if (await handle.requestPermission?.(opts) === 'granted') return true;
  } catch {}
  return false;
}

// 依次尝试 AppData（nativePath）、文件句柄（handle）、OPFS（opfsPath）、内嵌 Blob；
// 前一层失效（含大小校验不一致）时自动回退后一层。
export async function resolveStoredFile(
  source: BookSource,
  displayName: string,
  options: { promptPermission?: boolean; skipNative?: boolean } = {}
): Promise<{ file: File | null; failures: Array<{ kind: string; path?: string; error: unknown }> }> {
  const failures: Array<{ kind: string; path?: string; error: unknown }> = [];
  if (!options.skipNative && source.nativePath) {
    try {
      const stored = source.nativeReference
        ? await readNativeReferenceFile(source.nativeReference, source)
        : await getNativeFile(source.nativePath);
      if (typeof source.size === 'number' && stored.size !== source.size) {
        throw new Error(`原生存档文件大小不一致：${stored.size} / ${source.size}`);
      }
      return {
        file: makeRestoredFile(stored, displayName, source.lastModified || 0, stored.type),
        failures
      };
    } catch (err) {
      failures.push({ kind: 'native', path: source.nativePath, error: err });
    }
  }
  if (source.handle) {
    const granted = options.promptPermission === false
      ? await source.handle.queryPermission?.({ mode: 'read' }) === 'granted'
      : await ensureReadPermission(source.handle);
    if (!granted) {
      failures.push({ kind: 'handle', error: new Error('文件读取权限失效') });
    } else {
      try {
        const file = await source.handle.getFile();
        return {
          file: makeRestoredFile(file, displayName, source.lastModified || file.lastModified, file.type),
          failures
        };
      } catch (err) {
        failures.push({ kind: 'handle', error: err });
      }
    }
  }
  if (source.opfsPath) {
    try {
      const stored = await getFile(source.opfsPath);
      if (typeof source.size === 'number' && stored.size !== source.size) {
        throw new Error(`OPFS 文件大小不一致：${stored.size} / ${source.size}`);
      }
      return {
        file: makeRestoredFile(stored, displayName, source.lastModified || 0, stored.type),
        failures
      };
    } catch (err) {
      failures.push({ kind: 'opfs', path: source.opfsPath, error: err });
    }
  }
  if (source.blob) {
    try {
      return {
        file: makeRestoredFile(
          source.blob,
          displayName,
          source.lastModified || 0,
          source.blob.type
        ),
        failures
      };
    } catch (err) {
      failures.push({ kind: 'blob', error: err });
    }
  }
  return { file: null, failures };
}

export function createRangeEpubArchive(zip: RemoteZip): EpubArchive {
  const lowerMap = new Map<string, string>();
  for (const entry of zip.entries) {
    if (!entry.dir) {
      const lower = entry.name.toLowerCase();
      if (!lowerMap.has(lower)) lowerMap.set(lower, entry.name);
    }
  }
  const resolveSingle = (path: string) => (zip.file(path) ? path : lowerMap.get(path.toLowerCase()) || null);
  const entryFor = (path: string) => {
    const hit = resolveSingle(path);
    return hit ? zip.file(hit) : null;
  };
  return {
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
    readTexts: async paths => {
      const resolvedPaths = paths.map(path => resolveSingle(path) ?? path);
      if (typeof zip.readTexts === 'function') {
        return await zip.readTexts(resolvedPaths, MAX_EPUB_TEXT_BYTES);
      }
      // 兼容测试替身或精简 RemoteZip 实现：按顺序读取并强制 32 MiB 文本总上限。
      let total = 0;
      const texts: Array<string | null> = [];
      for (const path of resolvedPaths) {
        const text = await zip.file(path)?.async('text') ?? null;
        total += text ? new TextEncoder().encode(text).byteLength : 0;
        if (total > MAX_EPUB_TEXT_BYTES) throw new Error('EPUB 文本超过 32 MiB 安全上限');
        texts.push(text);
      }
      return texts;
    },
    readBlobByPath: async path => await entryFor(path)?.async('blob') ?? null,
    makePageItem: (path, url) => ({ zipEntry: entryFor(path), url }),
    bookFields: () => ({ zipContent: zip })
  };
}

function imageEntries(zip: RemoteZip): RemoteZipEntry[] {
  return zip.entries
    .filter(entry => !entry.dir && IMAGE_ENTRY.test(entry.name) && !isRangeJunkPath(entry.name))
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' }));
}

async function parseRangeEpub(
  source: RangeSource,
  name: string,
  id: string,
  metadataOnly: boolean
): Promise<Book | null> {
  const zip = await openRemoteZip(source);
  const archive = createRangeEpubArchive(zip);
  const fallbackTitle = name.replace(/(\.kepub)?\.epub$/i, '');
  if (!metadataOnly) return await parseEpubArchive(archive, { id, fallbackTitle });

  const metadata = await parseEpubArchive(archive, { id, fallbackTitle, metadataOnly: true });
  if (!(metadata as Book & { needsFullParse?: boolean }).needsFullParse) return metadata;
  return await parseEpubArchive(archive, { id, fallbackTitle });
}

async function parseRangeCbz(
  source: RangeSource,
  name: string,
  id: string,
  skipCover = false
): Promise<Book | null> {
  const zip = await openRemoteZip(source);
  const entries = imageEntries(zip);
  if (entries.length === 0) throw new Error('压缩包内未找到图片');

  const title = name.replace(/\.(cbz|zip)$/i, '');
  if (skipCover) {
    return {
      id,
      type: 'manga',
      format: 'cbz',
      title,
      pageItems: entries.map(entry => ({ zipEntry: entry, url: '' })),
      pageCount: entries.length,
      zipContent: zip
    };
  }

  const firstImage = await entries[0].async('blob');
  const thumbBlob = await createCoverThumbnail(firstImage);
  const coverBlob = thumbBlob || firstImage;
  const cover = URL.createObjectURL(coverBlob);
  try {
    return {
      id,
      type: 'manga',
      format: 'cbz',
      title,
      cover,
      coverBlob,
      ...(thumbBlob ? { coverIsThumb: true } : {}),
      pageItems: entries.map(entry => ({ zipEntry: entry, url: '' })),
      pageCount: entries.length,
      zipContent: zip
    };
  } catch (error) {
    URL.revokeObjectURL(cover);
    throw error;
  }
}

async function parseRangePdf(
  source: RangeSource,
  name: string,
  id: string,
  metadataOnly: boolean,
  signal?: AbortSignal,
  skipCover = false,
  chunkSize = LOCAL_RANGE_CHUNK_SIZE
): Promise<Book | null> {
  const pdf = await openRemotePdfDocument(source, chunkSize, signal);
  let cover: string | null = null;
  try {
    const pageCount = pdf.document.numPages || 0;
    if (pageCount <= 0) throw new Error('PDF 中没有可显示的页面');
    let coverBlob: Blob | null = null;
    if (!metadataOnly && !skipCover) {
      coverBlob = await renderPdfCoverBlob(pdf.document);
      cover = URL.createObjectURL(coverBlob);
    }
    return {
      id,
      type: 'manga',
      format: 'pdf',
      title: name.replace(/\.pdf$/i, ''),
      cover,
      coverBlob,
      pdfDoc: pdf.document,
      outline: null,
      pageItems: createPdfPageItems(pdf.document, pageCount),
      pageCount
    };
  } catch (error) {
    if (cover) URL.revokeObjectURL(cover);
    await pdf.destroy().catch(() => {});
    throw error;
  }
}

async function parseRangeMobi(
  source: RangeSource,
  name: string,
  id: string,
  metadataOnly: boolean
): Promise<Book | null> {
  try {
    const parsed = (await parseMobiRangeLazy(source, name, { metadataOnly })) as Book | null;
    if (!parsed) {
      await source.close?.();
      return null;
    }
    parsed.id = id;
    if (!metadataOnly && parsed.type === 'manga') {
      parsed.sourceDispose = () => source.close?.();
    } else {
      await source.close?.();
    }
    return parsed;
  } catch (error) {
    await Promise.resolve(source.close?.()).catch(() => {});
    throw error;
  }
}

export interface ParseRangeBookOptions {
  metadataOnly?: boolean;
  signal?: AbortSignal;
  skipCover?: boolean;
  pdfChunkSize?: number;
}

export async function parseRangeBook(
  source: RangeSource,
  name: string,
  id: string,
  options: ParseRangeBookOptions = {}
): Promise<Book | null> {
  if (!source || !Number.isSafeInteger(source.size) || source.size < 1) throw new Error('书籍文件大小无效');
  if (!validName(name) || typeof id !== 'string' || !id.trim()) throw new Error('书籍名称或 ID 无效');
  const cleanName = name.trim();
  const cleanId = id.trim();

  if (/\.epub$/i.test(cleanName)) return await parseRangeEpub(source, cleanName, cleanId, options.metadataOnly === true);
  if (/\.(cbz|zip)$/i.test(cleanName)) return await parseRangeCbz(source, cleanName, cleanId, options.skipCover === true);
  if (/\.pdf$/i.test(cleanName)) {
    return await parseRangePdf(
      source,
      cleanName,
      cleanId,
      options.metadataOnly === true,
      options.signal,
      options.skipCover === true,
      options.pdfChunkSize ?? LOCAL_RANGE_CHUNK_SIZE
    );
  }
  if (/\.(mobi|prc|azw|azw3|kf8)$/i.test(cleanName)) return await parseRangeMobi(source, cleanName, cleanId, options.metadataOnly === true);
  return null;
}

export async function buildReferencedImageBook(id: string, source: BookSource, cover = false): Promise<Book> {
  const entries = source.entries || [];
  const first = entries[0];
  if (!first?.nativeReference || !entries.every(entry => entry.nativeReference)) {
    throw new Error('图片文件夹引用不完整');
  }
  const coverBlob = cover ? await readNativeReferenceFile(first.nativeReference, first) : null;
  if (!cover) await openNativeReferenceSource(first.nativeReference, first);
  return {
    id,
    title: source.name,
    type: 'manga',
    format: 'images',
    cover: coverBlob ? URL.createObjectURL(coverBlob) : null,
    coverBlob,
    pageCount: entries.length,
    pageItems: entries.map(entry => ({
      zipEntry: { async: () => readNativeReferenceFile(entry.nativeReference!, entry) }
    }))
  };
}

function parseStoredFile(file: File, { skipPdfCover, ...options }: { id?: string; signal?: AbortSignal; skipPdfCover?: boolean } = {}) {
  if (/\.epub$/i.test(file.name)) return parseEpubFileLazy(file, options);
  if (/\.pdf$/i.test(file.name)) return parsePdfFileLazy(file, { signal: options.signal, metadataOnly: skipPdfCover });
  if (/\.(cbz|zip)$/i.test(file.name)) return parseCbzFileLazy(file, options);
  if (/\.(mobi|prc|azw|azw3|kf8)$/i.test(file.name)) return parseMobiFileLazy(file);
  if (/\.chm$/i.test(file.name)) return parseChmFileLazy(file, options);
  if (/\.md$/i.test(file.name)) return parseMarkdownFile(file);
  if (/\.txt$/i.test(file.name)) return parseTxtFile(file);
  return null;
}

function isStoredFileFormatSupported(file: File) {
  return /\.(epub|pdf|cbz|zip|mobi|prc|azw|azw3|kf8|chm|md|txt)$/i.test(file.name);
}

async function resolveFolderFiles(source: BookSource, signal?: AbortSignal) {
  const files: File[] = [];
  const failures: Array<{ kind: string; path?: string; error: unknown }> = [];
  for (const entry of source.entries || []) {
    if (signal?.aborted) break;
    const resolved = await resolveStoredFile(entry, basename(entry.path));
    const file = resolved.file;
    if (!file) {
      failures.push(...resolved.failures.map(item => ({ ...item, path: typeof entry.path === 'string' ? entry.path : undefined })));
      continue;
    }
    if (resolved.failures.length > 0) {
      console.warn('[HOMURA] 图片已从备用存档恢复', entry.path, resolved.failures.map(item => item.kind));
    }
    try {
      Object.defineProperty(file, 'customRelativePath', { value: entry.path, writable: false });
    } catch {}
    files.push(file);
  }
  return { files, failures };
}

async function buildLazyStoredFolderBook(bookId: string, source: BookSource): Promise<{ book: Book | null; failures: Array<{ kind: string; path?: string; error: unknown }> }> {
  const entries = (source.entries || [])
    .filter((entry) => !isJunkImagePath(entry.path || entry.name || ''))
    .slice()
    .sort((a, b) => basename(a.path || a.name).localeCompare(basename(b.path || b.name), undefined, { numeric: true, sensitivity: 'base' }));
  if (!entries.length) return { book: null, failures: [] };

  // 先校验首张可读图片以快速发现丢失/权限失效目录，其余图片全部按需懒读，避免千页图集一次撑爆内存。
  const firstResolved = await resolveStoredFile(entries[0], basename(entries[0].path || entries[0].name));
  if (!firstResolved.file) {
    return {
      book: null,
      failures: firstResolved.failures.map(item => ({ ...item, path: typeof entries[0].path === 'string' ? entries[0].path : undefined }))
    };
  }
  const coverBlob = firstResolved.file;
  const firstCoverUrl = URL.createObjectURL(coverBlob);
  const pageItems = entries.map((entry, idx) => ({
    zipEntry: {
      async: async () => {
        const res = await resolveStoredFile(entry, basename(entry.path || entry.name));
        if (!res.file) throw new Error(sourceFailureMessage(entry, res.failures, false));
        return res.file;
      }
    },
    url: idx === 0 ? firstCoverUrl : null
  }));
  return {
    book: {
      id: bookId,
      type: 'manga',
      format: 'images',
      title: source.name || '本地漫画图集',
      cover: firstCoverUrl,
      coverBlob,
      pageItems: pageItems as unknown as Book['pageItems'],
      pageCount: pageItems.length
    },
    failures: firstResolved.failures
  };
}

async function loadOutlineForStoredPdf(
  bookId: string,
  source: BookSource,
  signal?: AbortSignal
): Promise<PdfOutlineEntry[]> {
  if (signal?.aborted) return [];
  let doc: Awaited<ReturnType<typeof openPdfDocument>> | null = null;
  let destroyDoc: (() => Promise<void>) | null = null;
  try {
    if (source.nativeReference) {
      const range = await openNativeReferenceSource(source.nativeReference, source);
      const opened = await openRemotePdfDocument(range, LOCAL_RANGE_CHUNK_SIZE, signal);
      doc = opened.document;
      destroyDoc = opened.destroy;
    } else if (source.nativePath && canUseNativeStorage()) {
      if (typeof source.size === 'number' && source.size > 0 && source.size <= LOCAL_RANGE_THRESHOLD_BYTES) {
        const stored = await getNativeFile(source.nativePath);
        if (signal?.aborted) return [];
        const file = makeRestoredFile(stored, source.name || 'book.pdf', source.lastModified || 0, stored.type);
        doc = await openPdfDocument(file, signal);
        destroyDoc = () => destroyPdfDocument(doc);
      } else {
        const range = await openNativeStorageRangeSource(source.nativePath, source.size);
        const opened = await openRemotePdfDocument(range, LOCAL_RANGE_CHUNK_SIZE, signal);
        doc = opened.document;
        destroyDoc = opened.destroy;
      }
    } else {
      const { file } = await resolveStoredFile(source, source.name || 'book.pdf');
      if (!file || signal?.aborted) return [];
      doc = await openPdfDocument(file, signal);
      destroyDoc = () => destroyPdfDocument(doc);
    }
    if (!doc || signal?.aborted) return [];
    const entries = await readPdfOutline(doc, { signal });
    if (!signal?.aborted) {
      void HomuraStore.updateSourcePdfOutline(bookId, entries).catch(() => {});
    }
    return signal?.aborted ? [] : entries;
  } catch (err) {
    if (!signal?.aborted) console.warn('[HOMURA] 原生 PDF 书签目录懒解析失败', err);
    return [];
  } finally {
    if (destroyDoc) await destroyDoc().catch(() => {});
    else if (doc) await destroyPdfDocument(doc).catch(() => {});
  }
}

async function buildNativePdfBook(
  book: Book,
  source: BookSource,
  initialPage: number,
  hasCover: boolean,
  signal?: AbortSignal
): Promise<Book | null> {
  const targetPage = Math.max(0, initialPage);
  const opened = await openNativePdf(
    book.id,
    source.nativeReference
      ? { referenceToken: source.nativeReference, initialPage: targetPage }
      : { path: source.nativePath, initialPage: targetPage }
  );
  if (signal?.aborted) {
    await closeNativeArchive(book.id).catch(() => {});
    return null;
  }
  const convertFileSrc = typeof window !== 'undefined' ? window.__TAURI__?.core?.convertFileSrc : null;
  const initialIndex = Number.isInteger(opened.initialPage?.index)
    ? (opened.initialPage!.index as number)
    : targetPage;
  const initialUrl = opened.initialPage?.path && typeof convertFileSrc === 'function'
    ? convertFileSrc(opened.initialPage.path)
    : '';
  const pageItems = Array.from({ length: opened.pageCount }, (_, index) => {
    const preRendered = index === initialIndex && !!initialUrl;
    return {
      nativeArchiveId: book.id,
      nativeArchivePath: source.nativePath || null,
      nativeArchiveMode: 'pdf',
      nativeIndex: index,
      imageWidth: preRendered ? Math.max(0, Number(opened.initialPage?.width) || 0) : 0,
      imageHeight: preRendered ? Math.max(0, Number(opened.initialPage?.height) || 0) : 0,
      url: preRendered ? initialUrl : null,
      ...(preRendered ? { urlIsAsset: true } : {})
    };
  });

  let coverBlob: Blob | null = null;
  let cover: string | null = null;
  if (!hasCover) {
    try {
      const page = await readNativePageBlob(book.id, 0);
      coverBlob = page.blob;
      cover = URL.createObjectURL(page.blob);
    } catch {
      // 封面补取失败不影响正文打开
    }
  }
  if (signal?.aborted) {
    if (cover) URL.revokeObjectURL(cover);
    await closeNativeArchive(book.id).catch(() => {});
    return null;
  }
  const cachedOutline = Array.isArray(source.pdfOutline) ? source.pdfOutline : null;
  return {
    id: book.id,
    type: 'manga',
    format: 'pdf',
    title: book.title || (source.name || 'book').replace(/\.pdf$/i, ''),
    cover,
    coverBlob,
    pageCount: opened.pageCount,
    pageItems: pageItems as unknown as Book['pageItems'],
    outline: cachedOutline,
    loadOutline: cachedOutline ? null : (outlineSignal?: AbortSignal) => loadOutlineForStoredPdf(book.id, source, outlineSignal),
    nativeArchiveId: book.id,
    nativeArchivePath: source.nativePath || null,
    nativeArchiveMode: 'pdf',
    nativeReference: source.nativeReference || null
  };
}

function restoreNativeMangaManifest(
  book: Book,
  source: BookSource,
  manifest: {
    items: Array<{ index: number; width?: number; height?: number }>;
    toc?: BookTocEntry[];
  },
  mode: 'document' | 'pages' = 'document',
  format: 'epub' | 'cbz' = 'epub'
) {
  const nativeArchiveId = book.nativeArchiveId || book.id;
  const nativeArchivePath = source.nativePath;
  const pageItems = manifest.items.map((item) => ({
    nativeArchiveId,
    nativeArchivePath,
    nativeArchiveMode: mode,
    nativeIndex: item.index,
    imageWidth: Math.max(0, Number(item.width) || 0),
    imageHeight: Math.max(0, Number(item.height) || 0),
    url: null
  }));
  return {
    id: book.id,
    type: 'manga',
    format,
    title: book.title,
    pageItems,
    pageCount: pageItems.length,
    ...(Array.isArray(manifest.toc) && manifest.toc.length > 0 ? { toc: manifest.toc } : {}),
    nativeArchiveId,
    nativeArchivePath,
    nativeArchiveMode: mode
  };
}

// 原位入库的图片型 EPUB：按条目名清单直接重建页序，不再解析全书 XHTML。
async function restoreRangeMangaManifest(
  book: Book,
  source: BookSource,
  manifest: { entries: string[]; toc?: BookTocEntry[] },
  format: 'epub' | 'cbz' = 'epub',
  signal?: AbortSignal
) {
  if (!source.nativeReference) return null;
  const range = await openNativeReferenceSource(source.nativeReference, source);
  try {
    const zip = await openRemoteZip(range);
    if (signal?.aborted) {
      await Promise.resolve(range.close?.()).catch(() => {});
      return null;
    }
    const entries = manifest.entries
      .map(name => zip.file(name))
      .filter((entry): entry is NonNullable<ReturnType<typeof zip.file>> => !!entry);
    if (entries.length !== manifest.entries.length) throw new Error('区间页清单条目缺失');
    const pageItems = entries.map(entry => ({ zipEntry: entry, url: null }));
    return {
      id: book.id,
      type: 'manga',
      format,
      title: book.title,
      pageItems,
      pageCount: pageItems.length,
      zipContent: zip,
      sourceDispose: () => range.close?.(),
      ...(Array.isArray(manifest.toc) && manifest.toc.length > 0 ? { toc: manifest.toc } : {})
    };
  } catch (err) {
    await Promise.resolve(range.close?.()).catch(() => {});
    throw err;
  }
}

// 阅读器打开书籍的唯一入口：从 IndexedDB 读出 BookSource 后按意图选择最优通道并维护降级边界。
export async function readStoredBook(
  metadata: BookMetadata,
  signal?: AbortSignal,
  onReadError?: (message: string) => void
): Promise<Book | null> {
  const book: Book = { ...metadata };
  requestBookCover(metadata);
  let sourceError: unknown = null;
  const sourceRaw = await HomuraStore.getSource(book.id).catch((err) => {
    sourceError = err;
    return null;
  });
  let source = sourceRaw as BookSource | null;
  if (sourceError) {
    console.error('[HOMURA] 读取本地存档失败', sourceError);
    return null;
  }
  if (!source) {
    console.warn('[HOMURA] 本地存档已丢失', book.id);
    return null;
  }

  if (signal?.aborted) return null;

  if (source.kind === 'managed') {
    applyManagedNovel(book, source.managedArchive);
    return book;
  }

  if (source.nativeReference) {
    try {
      const archive = await loadSmartArchive(book.id, source);
      if (archive) {
        applyManagedNovel(book, archive);
        book.openedFromSmartArchive = true;
        return book;
      }
    } catch (err) {
      console.warn('[HOMURA] 智能存档读取失败，尝试原文件', err);
    }
  }

  let offlineRemoteMeta: { offlineSize?: number } | null = null;
  const offlineMissingMessage = '离线副本文件已丢失或损坏，请移除本地副本后重新下载';
  const failOfflineOrNull = () => {
    if (offlineRemoteMeta && !signal?.aborted) throw new Error(offlineMissingMessage);
    return null;
  };
  const makeOfflineLocalSource = (remote: BookSource): { localSource: BookSource; meta: { offlineSize?: number } } => {
    const offlineSize = typeof remote.offlineSize === 'number' && Number.isSafeInteger(remote.offlineSize) && remote.offlineSize >= 0
      ? remote.offlineSize
      : (typeof remote.size === 'number' && Number.isSafeInteger(remote.size) && remote.size >= 0 ? remote.size : undefined);
    if (!remote.offlineNativePath && !remote.offlineOpfsPath) {
      throw new Error(offlineMissingMessage);
    }
    return {
      meta: { offlineSize },
      localSource: {
        kind: 'file',
        name: remote.name,
        ...(offlineSize !== undefined ? { size: offlineSize } : {}),
        ...(remote.offlineNativePath ? { nativePath: remote.offlineNativePath } : {}),
        ...(remote.offlineOpfsPath ? { opfsPath: remote.offlineOpfsPath } : {})
      }
    };
  };

  if (source.kind === 'webdav') {
    const remote = normalizeRemoteBookSource(source);
    if (source.offlineNativePath || source.offlineOpfsPath) {
      // 存在离线副本时严格走本地读取，绝不因网络断开或会话失效而静默回退远端。
      const offline = makeOfflineLocalSource(remote);
      offlineRemoteMeta = offline.meta;
      source = offline.localSource;
    } else {
      const config = await resolveRemoteBookConfig(remote);
      const { openRemoteBook } = await import('./remoteBooks.ts');
      if (signal?.aborted) return null;
      const parsed = await openRemoteBook(new WebDavBooksClient(config), {
        href: remote.href, name: remote.name, directory: false, size: remote.size ?? null, etag: null
      }, remote.username, onReadError, signal);
      if (parsed.id !== book.id) {
        await releaseReadingResources(parsed);
        throw new Error('云端书籍引用无效');
      }
      Object.assign(book, parsed, {
        cover: book.cover, coverBlob: book.coverBlob, customCoverBlob: book.customCoverBlob,
        favorite: book.favorite, remote: true, remoteShelf: true, restored: false
      });
      releaseParsedCover(parsed);
      return book;
    }
  } else if (source.kind === 'gdrive') {
    const remote = normalizeGDriveBookSource(source);
    if (source.offlineNativePath || source.offlineOpfsPath) {
      // 存在离线副本时严格走本地读取，绝不因授权过期或断网而发起网络请求。
      const offline = makeOfflineLocalSource(remote);
      offlineRemoteMeta = offline.meta;
      source = offline.localSource;
    } else {
      const { accountSub } = await resolveGDriveAccount(remote);
      const { openGDriveBook } = await import('./remoteBooks.ts');
      if (signal?.aborted) return null;
      const parsed = await openGDriveBook(new GDriveBooksClient(), {
        id: remote.fileId, name: remote.name, directory: false, size: remote.size ?? null
      }, accountSub, onReadError, signal);
      if (parsed.id !== book.id) {
        await releaseReadingResources(parsed);
        throw new Error('云端书籍引用无效');
      }
      Object.assign(book, parsed, {
        cover: book.cover, coverBlob: book.coverBlob, customCoverBlob: book.customCoverBlob,
        favorite: book.favorite, remote: true, remoteShelf: true, restored: false
      });
      releaseParsedCover(parsed);
      return book;
    }
  } else if (source.kind === 'onedrive') {
    const remote = normalizeOneDriveBookSource(source);
    if (source.offlineNativePath || source.offlineOpfsPath) {
      // 存在离线副本时严格走本地读取，绝不因授权过期或断网而发起网络请求。
      const offline = makeOfflineLocalSource(remote);
      offlineRemoteMeta = offline.meta;
      source = offline.localSource;
    } else {
      const { accountId } = await resolveOneDriveAccount(remote);
      const { openOneDriveBook } = await import('./remoteBooks.ts');
      if (signal?.aborted) return null;
      const parsed = await openOneDriveBook(new OneDriveBooksClient(), {
        id: remote.itemId,
        driveId: remote.driveId,
        name: remote.name,
        directory: false,
        size: remote.size ?? null,
        lastModified: null,
        etag: null,
        ctag: null,
        hash: null,
        isRemoteItem: false
      }, accountId, onReadError, signal);
      if (parsed.id !== book.id) {
        await releaseReadingResources(parsed);
        throw new Error('云端书籍引用无效');
      }
      Object.assign(book, parsed, {
        cover: book.cover, coverBlob: book.coverBlob, customCoverBlob: book.customCoverBlob,
        favorite: book.favorite, remote: true, remoteShelf: true, restored: false
      });
      releaseParsedCover(parsed);
      return book;
    }
  }

  let parsed: Book | null = null;
  if (source.kind === 'folder' && source.entries?.some(entry => entry.nativeReference)) {
    parsed = await buildReferencedImageBook(book.id, source);
  } else if (source.kind === 'folder') {
    const usesLazyBacking = (source.entries || []).some(entry => !!(entry.nativePath || entry.opfsPath || entry.handle));
    if (usesLazyBacking) {
      const { book: lazyBook, failures } = await buildLazyStoredFolderBook(book.id, source);
      logSourceFailures(book.id, failures);
      if (!lazyBook) {
        console.warn('[HOMURA] 原文件夹恢复失败', sourceFailureMessage(source, failures, true));
        return null;
      }
      parsed = lazyBook;
    } else {
      const { files, failures } = await resolveFolderFiles(source, signal);
      if (signal?.aborted) return null;
      logSourceFailures(book.id, failures);
      if (files.length === 0) {
        console.warn('[HOMURA] 原文件夹恢复失败', sourceFailureMessage(source, failures, true));
        return null;
      }
      if (failures.length > 0) {
        console.warn(`[HOMURA] 有 ${failures.length} 张图片未从本地存档恢复`);
      }
      const groups = buildImageFolderBooks(files);
      await Promise.all(groups.slice(1).map(group => releaseReadingResources(group.book as Book)));
      parsed = groups.length > 0 ? (groups[0].book as unknown as Book) : null;
    }
  } else {
    if (/\.pdf$/i.test(source.name || '') && canUseNativePdf() && (source.nativeReference || source.nativePath)) {
      let initialPage = 0;
      try {
        const rec = await HomuraStore.getProgress(book.id);
        if (rec && Number.isInteger(rec.index) && (rec.index as number) >= 0) {
          initialPage = rec.index as number;
        }
      } catch {}
      if (typeof book.pageCount === 'number' && book.pageCount > 0) {
        initialPage = Math.min(initialPage, book.pageCount - 1);
      }
      if (signal?.aborted) return null;
      try {
        parsed = await buildNativePdfBook(
          book,
          source,
          initialPage,
          hasStoredBookCover(book) || !!book.cover,
          signal
        );
      } catch (err) {
        if (signal?.aborted) return null;
        if (!shouldFallbackNativeArchive(err)) {
          console.warn('[HOMURA] 原生 PDF 被安全或限额规则拒绝，不再回退', err);
          return failOfflineOrNull();
        }
        console.warn('[HOMURA] 原生 PDF 打开失败，回退 pdf.js 解析', err);
      }
    }
    if (!parsed && signal?.aborted) return null;
    if (!parsed && source.nativeReference) {
      const sourceName = source.name || '';
      const isArchive = /\.(epub|cbz|zip)$/i.test(sourceName);
      // 已有区间页清单时直接重建页序：上千页的原位 EPUB 重开不必再遍历全书 XHTML。
      const manifest = source.nativePageManifest as {
        entries?: string[];
        toc?: BookTocEntry[];
      } | null | undefined;
      if (isArchive && isNativeMangaManifestValid(manifest, 'zip') && Array.isArray(manifest?.entries)) {
        try {
          parsed = await restoreRangeMangaManifest(
            book,
            source,
            { entries: manifest.entries, toc: manifest.toc },
            /\.epub$/i.test(sourceName) ? 'epub' : 'cbz',
            signal
          ) as unknown as Book;
        } catch (err) {
          if (signal?.aborted) return null;
          console.warn('[HOMURA] 区间页清单恢复失败，回退完整解析', book.id, err);
          parsed = null;
        }
      }
      const canStreamRange = /\.pdf$/i.test(sourceName)
        || /\.(mobi|prc|azw|azw3|kf8)$/i.test(sourceName)
        || ((isAndroid || !canUseNativeArchive()) && isArchive);
      if (!parsed && canStreamRange) {
        const input = await openNativeReferenceSource(source.nativeReference, source);
        try {
          parsed = await parseRangeBook(input, sourceName, book.id, {
            metadataOnly: /\.pdf$/i.test(sourceName) && (hasStoredBookCover(book) || !!book.cover),
            signal
          });
        } catch (err) {
          await Promise.resolve(input.close?.()).catch(() => {});
          throw err;
        }
        if (!parsed) {
          await input.close?.();
          return null;
        }
        if (!parsed.sourceDispose) parsed.sourceDispose = () => input.close?.();
      }
    }
    // 原生 EPUB / CBZ 不需要把整个原文件读回 JS；允许恢复的失败才回退完整读取。
    if (!parsed && source.nativePath && canUseNativeArchive()) {
      if (/\.epub$/i.test(source.name || '')) {
        if (isNativeMangaManifestValid(source.nativePageManifest, 'native')) {
          try {
            // 快路径仍要验证 ZipFile 会话；失败时按既有规则回退完整存档读取。
            await ensureNativeArchiveSession({
              nativeArchiveId: book.nativeArchiveId || book.id,
              nativeArchivePath: source.nativePath,
              nativeArchiveMode: 'document'
            });
            // 漫画页清单已包含页序与尺寸，恢复书架时不需要读正文。
            parsed = restoreNativeMangaManifest(book, source, source.nativePageManifest as { items: Array<{ index: number; width?: number; height?: number }>; toc?: BookTocEntry[] }) as unknown as Book;
          } catch (err) {
            await closeNativeArchive(book.nativeArchiveId || book.id).catch(() => {});
            if (!shouldFallbackNativeArchive(err)) {
              console.warn('[HOMURA] 漫画页清单对应的原生会话被安全或限额规则拒绝', err);
              return failOfflineOrNull();
            }
            console.warn('[HOMURA] 漫画页清单原生会话不可用，回退完整存档读取', err);
          }
        }
        if (!parsed) {
          try {
            parsed = (await parseEpubNativeArchive(source.nativePath, {
              id: book.id,
              name: source.name
            })) as unknown as Book;
          } catch (err) {
            if (!shouldFallbackNativeArchive(err)) {
              console.warn('[HOMURA] 原生 EPUB 被安全或限额规则拒绝，不再回退', err);
              return failOfflineOrNull();
            }
            console.warn('[HOMURA] 原生 EPUB 恢复失败，回退完整存档读取', err);
          }
        }
      } else if (/\.(cbz|zip)$/i.test(source.name || '')) {
        // 页清单已含页序与尺寸；冷启动只需重开 ZipFile，不必再扫描整本图片尺寸。
        if (isNativeMangaManifestValid(source.nativePageManifest, 'native')) {
          try {
            await ensureNativeArchiveSession({
              nativeArchiveId: book.nativeArchiveId || book.id,
              nativeArchivePath: source.nativePath,
              nativeArchiveMode: 'pages'
            });
            parsed = restoreNativeMangaManifest(
              book,
              source,
              source.nativePageManifest as { items: Array<{ index: number; width?: number; height?: number }>; toc?: BookTocEntry[] },
              'pages',
              'cbz'
            ) as unknown as Book;
          } catch (err) {
            await closeNativeArchive(book.nativeArchiveId || book.id).catch(() => {});
            if (!shouldFallbackNativeArchive(err)) {
              console.warn('[HOMURA] CBZ 页清单对应的原生会话被安全或限额规则拒绝', err);
              return failOfflineOrNull();
            }
            console.warn('[HOMURA] CBZ 页清单原生会话不可用，回退完整解析', err);
          }
        }
        if (!parsed) {
          try {
            parsed = (await parseCbzNativeArchive(source.nativePath, {
              id: book.id,
              name: source.name
            })) as unknown as Book;
          } catch (err) {
            if (!shouldFallbackNativeArchive(err)) {
              console.warn('[HOMURA] 原生压缩包被安全或限额规则拒绝，不再回退', err);
              return failOfflineOrNull();
            }
            console.warn('[HOMURA] 原生压缩包恢复失败，回退完整存档读取', err);
          }
        }
      }
    }

    // 原生 CHM 按需打开会话并加载初始章节窗口，避免将整本目录与所有章节一次性解出。
    if (!parsed && source.nativePath && !(isAndroid && source.nativeReference) && /\.chm$/i.test(source.name || '') && canUseNativeChm()) {
      let initialChapterIndex = 0;
      try {
        const rec = await HomuraStore.getProgress(book.id);
        if (rec && Number.isInteger(rec.chapterIndex) && (rec.chapterIndex as number) >= 0) {
          initialChapterIndex = rec.chapterIndex as number;
        }
      } catch {}
      try {
        parsed = (await parseChmNativeArchive(source.nativePath, {
          id: book.id,
          name: source.name,
          initialChapterIndex
        })) as unknown as Book;
      } catch (err) {
        if (!shouldFallbackNativeArchive(err)) {
          console.warn('[HOMURA] 原生 CHM 被安全或限额规则拒绝，不再回退', err);
          return failOfflineOrNull();
        }
        console.warn('[HOMURA] 原生 CHM 恢复失败', err);
      }
    }

    // 原生 AppData 中的 PDF 直接按字节区间流式打开，不整本读入 WebView 内存；
    // 小于阈值的本地 PDF 直接走单次 readFile，避免多次 Range IPC 往返。
    if (
      !parsed
      && source.nativePath
      && !source.nativeReference
      && /\.pdf$/i.test(source.name || '')
      && canUseNativeStorage()
      && !(typeof source.size === 'number' && source.size > 0 && source.size <= LOCAL_RANGE_THRESHOLD_BYTES)
    ) {
      let range: RangeSource | null = null;
      try {
        range = await openNativeStorageRangeSource(source.nativePath, source.size);
        const hasCover = hasStoredBookCover(book) || !!book.cover;
        parsed = await parseRangeBook(range, source.name || 'book.pdf', book.id, { metadataOnly: hasCover, signal });
        if (!parsed) await Promise.resolve(range.close?.()).catch(() => {});
      } catch (err) {
        await Promise.resolve(range?.close?.()).catch(() => {});
        if (signal?.aborted) return null;
        if ((source.size || 0) > 128 * 1024 * 1024) {
          console.warn('[HOMURA] 大型原生 PDF 分块打开失败，跳过整本回退', book.id, err);
          return failOfflineOrNull();
        }
        console.warn('[HOMURA] 原生 PDF 分块打开失败，回退完整存档读取', err);
      }
    }

    // 原生 AppData 中的大体积 MOBI 直接按字节区间流式解析，避免整本漫画读入 WebView 内存。
    if (!parsed && source.nativePath && !source.nativeReference && /\.(mobi|prc|azw|azw3|kf8)$/i.test(source.name || '') && (source.size || 0) > NATIVE_MOBI_MAX_BYTES && canUseNativeStorage()) {
      try {
        const range = await openNativeStorageRangeSource(source.nativePath, source.size);
        try {
          parsed = (await parseMobiRangeLazy(range, source.name || 'book.mobi')) as unknown as Book | null;
          if (parsed?.type === 'manga') parsed.sourceDispose = () => range.close?.();
        } finally {
          if (!parsed?.sourceDispose) await range.close?.();
        }
      } catch (err) {
        if ((source.size || 0) > 128 * 1024 * 1024) {
          console.warn('[HOMURA] 大型原生 MOBI 分块打开失败，跳过整本回退', book.id, err);
          return failOfflineOrNull();
        }
        console.warn('[HOMURA] 原生 MOBI 分块打开失败，回退完整存档读取', err);
      }
    }

    if (!parsed) {
      if (signal?.aborted) return null;
      if (/\.(epub|cbz|zip)$/i.test(source.name || '')) {
        const sizeError = archiveFallbackSizeError(source.size || 0, !!source.nativePath);
        if (sizeError) {
          console.warn('[HOMURA] 大型压缩包需要原生通道，跳过整包回退', book.id, sizeError.message);
          return failOfflineOrNull();
        }
      }
      const { file, failures } = await resolveStoredFile(source, source.name || 'book');
      if (signal?.aborted) return null;
      logSourceFailures(book.id, failures);
      if (!file) {
        console.warn('[HOMURA] 原文件恢复失败', sourceFailureMessage(source, failures, false));
        return failOfflineOrNull();
      }
      try {
        parsed = (await parseStoredFile(file, {
          id: book.id,
          signal,
          skipPdfCover: hasStoredBookCover(book) || !!book.cover
        })) as unknown as Book;
      } catch (err) {
        console.error('[HOMURA] 本地存档解析失败', err);
        return failOfflineOrNull();
      }
      if (!parsed) {
        if (!isStoredFileFormatSupported(file)) {
          console.warn('[HOMURA] 无法识别本地存档格式', file.name);
        }
        return failOfflineOrNull();
      }
    }
  }

  if (!parsed) return failOfflineOrNull();
  const allowZipEntries = !!source.nativeReference && !parsed.nativeArchiveId;
  const nativePageManifest = createNativeMangaManifest(parsed, { allowZipEntries });
  if (
    !offlineRemoteMeta
    && !signal?.aborted
    && nativePageManifest
    && (source.nativePath || source.nativeReference)
    && !isNativeMangaManifestValid(source.nativePageManifest, nativePageManifest.mode)
  ) {
    // 旧存档第一次仍要完整解析；把页清单补进来源，下次冷启动直接走快路径。
    try {
      await HomuraStore.updateSourceManifest(book.id, nativePageManifest);
    } catch (err) {
      console.warn('[HOMURA] 漫画页清单回写失败', err);
    }
  }
  const previousMeta = {
    type: book.type,
    author: book.author,
    format: book.format || null,
    pageCount: book.pageCount
  };
  book.type = parsed.type;
  book.author = book.author ?? parsed.author;
  book.format = parsed.format;
  book.epubFixedLayout = parsed.epubFixedLayout;
  book.pageCount = parsed.pageCount;
  book.pageItems = parsed.pageItems;
  book.readingDirection = (parsed.readingDirection || undefined) as string | undefined;
  book.zipContent = parsed.zipContent;
  book.resourceUrls = parsed.resourceUrls;
  book.sourceDispose = parsed.sourceDispose;
  book.pdfDoc = parsed.pdfDoc;
  book.outline = parsed.outline || (Array.isArray(source.pdfOutline) ? source.pdfOutline : null);
  book.loadOutline = parsed.loadOutline || null;
  book.chmOutline = parsed.chmOutline || null;
  book.chmLoadChapters = parsed.chmLoadChapters || null;
  book.epubOutline = parsed.epubOutline || null;
  book.toc = parsed.toc || null;
  book.chapters = parsed.chapters;
  book.epubStyleSheets = parsed.epubStyleSheets;
  book.nativeArchiveId = (parsed.nativeArchiveId || undefined) as string | undefined;
  book.nativeArchivePath = parsed.nativeArchiveId
    ? (parsed.nativeArchivePath || source.nativePath || null)
    : (null as string | null);
  book.nativeArchiveMode = (parsed.nativeArchiveMode as string | undefined) || null;
  book.nativeReference = parsed.nativeReference || null;
  book.nativeEntryIndexByPath = parsed.nativeEntryIndexByPath || null;
  book.nativeArchiveStaged = false;
  // 书架元数据里保存的是小封面，重新解析出的大图不应覆盖它；
  // 只有旧存档没有封面时才回退到解析结果。
  if (hasStoredBookCover(book) || book.cover) releaseParsedCover(parsed);
  else {
    book.cover = parsed.cover || book.cover;
    book.coverBlob = parsed.coverBlob;
  }
  if (!book.coverBlob && book.hasCover !== true && book.hasCustomCover !== true) book.coverBlob = parsed.coverBlob;
  if (offlineRemoteMeta) {
    book.remote = true;
    book.remoteShelf = true;
    book.offlineCached = true;
    if (offlineRemoteMeta.offlineSize !== undefined) book.offlineSize = offlineRemoteMeta.offlineSize;
  }
  book.restored = false;
  // 旧版本可能把带彩插的轻小说存成漫画；重新解析后把更正写回书架元数据。
  const metaNeedsRefresh = previousMeta.type !== book.type
    || previousMeta.author !== book.author
    || previousMeta.format !== (book.format || null)
    || previousMeta.pageCount !== book.pageCount;
  if (!signal?.aborted && metaNeedsRefresh) {
    try {
      await HomuraStore.updateBookMeta(book.id, {
        type: book.type,
        author: book.author,
        format: (book.format || undefined) as string | undefined,
        pageCount: book.pageCount
      });
    } catch (err) {
      console.warn('[HOMURA] 书本信息回写失败，下次打开会再次校正', err);
    }
  }
  return book;
}

// 重新定位原文件时的严格校验入口：失败直接抛错，成功或异常都确保释放临时解析预览。
export async function verifyReplacementBookSource(source: BookSource): Promise<void> {
  const name = source.name || '';
  const id = `verify_${crypto.randomUUID()}`;
  let preview: Book | null = null;
  let rangeInput: RangeSource | null = null;
  try {
    if (source.nativeReference) {
      rangeInput = await openNativeReferenceSource(source.nativeReference, source);
      const nativePath = source.nativePath || '';
      if (!isAndroid && canUseNativeArchive() && /\.(epub|cbz|zip)$/i.test(name)) {
        if (!nativePath) throw new Error('选中的原文件缺少原生路径');
        preview = /\.epub$/i.test(name)
          ? (await parseEpubNativeArchive(nativePath, { id, name })) as Book | null
          : await parseCbzNativeArchive(nativePath, { id, name });
      } else if (/\.chm$/i.test(name)) {
        if (isAndroid || !canUseNativeChm() || !nativePath) throw new Error('原位置入库暂不支持在当前平台打开 CHM 文件');
        preview = await parseChmNativeArchive(nativePath, { id, name, metadataOnly: true });
      } else if (/\.(epub|cbz|zip|pdf)$/i.test(name)) {
        preview = await parseRangeBook(rangeInput, name, id, { metadataOnly: /\.pdf$/i.test(name) });
      } else {
        const file = await readNativeReferenceFile(source.nativeReference, source);
        const parser = /\.md$/i.test(name) ? parseMarkdownFile : /\.txt$/i.test(name) ? parseTxtFile : parseMobiFileLazy;
        preview = (await parser(file)) as Book | null;
      }
    } else {
      const { file, failures } = await resolveStoredFile(source, name || 'book');
      if (!file) throw new Error(sourceFailureMessage(source, failures, false));
      preview = (await parseStoredFile(file, { id, skipPdfCover: /\.pdf$/i.test(file.name) })) as Book | null;
    }
    if (!preview) throw new Error('选中的原文件无法打开');
  } finally {
    if (preview) await discardParsedBook(preview).catch(() => {});
    await Promise.resolve(rangeInput?.close?.()).catch(() => {});
  }
}

// 详情页轻量预览的统一传输打开器：NativeArchive → NativeRef/AppData Range → Handle/OPFS/Blob Range。
// 原生安全或限额拒绝时通过 blocked=true 阻止后续通道回退。
export async function openEpubPreviewArchive<T>(
  bookId: string,
  source: BookSource,
  readArchive: (archive: EpubArchive) => Promise<T>
): Promise<{ result: T | null; blocked: boolean }> {
  if (source.nativePath && !source.nativeReference && canUseNativeArchive()) {
    const previewId = `detail_preview_${bookId}`;
    try {
      const archive = await createNativeEpubArchive(source.nativePath, { id: previewId });
      const value = await readArchive(archive);
      if (value) return { result: value, blocked: false };
    } catch (err) {
      if (!shouldFallbackNativeArchive(err)) return { result: null, blocked: true };
      console.warn('[HOMURA] 原生通道读取 EPUB 详情预览失败，尝试回退', err);
    } finally {
      await closeNativeArchive(previewId).catch(() => {});
    }
  }

  if (source.nativeReference || (source.nativePath && canUseNativeStorage())) {
    try {
      const range = source.nativeReference
        ? await openNativeReferenceSource(source.nativeReference, source)
        : await openNativeStorageRangeSource(source.nativePath!, source.size);
      try {
        const archive = createRangeEpubArchive(await openRemoteZip(range));
        const value = await readArchive(archive);
        if (value) return { result: value, blocked: false };
      } finally {
        await range.close?.();
      }
    } catch (err) {
      console.warn('[HOMURA] 按区间读取 EPUB 详情预览失败', err);
    }
  }

  const { file } = await resolveStoredFile(source, source.name || 'book.epub', {
    skipNative: true,
    promptPermission: false
  });
  if (file && file.size > 0) {
    try {
      const zip = await openRemoteZip({
        size: file.size,
        async read(start, end) {
          const safeStart = Math.max(0, start);
          const safeEnd = Math.min(file.size, end);
          if (safeStart >= safeEnd) return new Uint8Array(0);
          return new Uint8Array(await file.slice(safeStart, safeEnd).arrayBuffer());
        }
      });
      return { result: await readArchive(createRangeEpubArchive(zip)), blocked: false };
    } catch (err) {
      console.warn('[HOMURA] Blob 读取 EPUB 详情预览失败', err);
    }
  }

  return { result: null, blocked: false };
}
