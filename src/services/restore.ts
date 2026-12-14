/* ============================================================================
   HOMURA · 本地存档
   ----------------------------------------------------------------------------
   把导入来源写进 IndexedDB，并在重新打开应用时取回原始文件、重新解析书籍。
   ========================================================================== */

import { normalizeRemoteBookSource, resolveRemoteBookConfig } from './remoteBookSource.ts';
import { WebDavBooksClient } from './webdavBooks.ts';
import { HomuraStore } from './storage.ts';
import type { Book, BookMetadata, BookSource, PdfOutlineEntry, SourceFileHandle } from '../types.ts';
import { canUseOPFS, isAndroid } from './platform.ts';
import { putFile, getFile, removeFile, removeBookDir } from './opfs.ts';
import {
  canUseNativeStorage,
  getNativeFile,
  nativeFilePath,
  openNativeStorageRangeSource,
  putNativeFile,
  removeNativeBookDir,
  removeNativeFile
} from './nativeStorage.ts';
import { parseEpubFileLazy, parseCbzFileLazy, parseCbzNativeArchive, parseChmFileLazy, parseChmNativeArchive, parseTxtFile, parseMobiFileLazy, parseMobiRangeLazy, parseMarkdownFile, parsePdfFileLazy, buildImageFolderBooks, isJunkImagePath } from './parsers.ts';
import {
  destroyPdfDocument,
  LOCAL_RANGE_CHUNK_SIZE,
  LOCAL_RANGE_THRESHOLD_BYTES,
  openPdfDocument,
  openRemotePdfDocument
} from './pdf.ts';
import { readPdfOutline } from './pdfOutline.ts';
import { canUseNativeChm } from './nativeChm.ts';
import { NATIVE_MOBI_MAX_BYTES } from './mobi.ts';
import {
  createNativeMangaManifest,
  isNativeMangaManifestValid,
  parseEpubNativeArchive
} from './epubParser.ts';
import { createCoverThumbnail } from './coverThumb.ts';
import { hasStoredBookCover, requestBookCover } from './bookCover.ts';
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
import {
  isAndroidContentUri,
  stageNativeImportPath,
  stageNativeImportUri
} from './nativeImport.ts';
import { openNativeReferenceSource, readNativeReferenceFile } from './nativeReference.ts';
import { parseRangeBook } from './rangeBook.ts';
import { applyManagedNovel } from './managedBook.ts';
import { releaseReadingResources } from './readingSession.ts';
import { loadSmartArchive } from './smartStorageRuntime.ts';

const nowMs = typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? () => performance.now()
  : () => Date.now();

/** 已存档来源条目（文件夹内的单张图片/文件） */
type StoredEntry = BookSource;

/** 已存档来源：kind / name / blob / handle / 原生与 OPFS 路径等 */
type StoredSource = BookSource;

/** 解析/暂存过程中携带运行时字段的书本对象 */
type BookLike = Book;

export function makeFileSource(file: File & { customHandle?: FileSystemFileHandle | null }) {
  const source: StoredSource = {
    kind: 'file',
    name: file.name,
    size: file.size,
    lastModified: file.lastModified || Date.now(),
    blob: file
  };
  if (file.customHandle) source.handle = file.customHandle;
  return source;
}

// 原生 EPUB / CBZ 在解析前先流式落到 AppData，Android 插件或桌面 Rust
// 随后直接按路径随机读取。
// source.preStaged 让 persistBook 复用这份已写好的文件，避免导入后再整本复制一次。
export async function stageNativeFileSource(bookId: string, file: File & { customHandle?: FileSystemFileHandle | null }) {
  if (!canUseNativeStorage()) throw new Error('原生存档不可用');
  const nativePath = await putNativeFile(
    nativeFilePath(bookId, `source/${file.name || 'source'}`),
    file
  );
  const source: StoredSource = {
    kind: 'file',
    name: file.name,
    size: file.size,
    lastModified: file.lastModified || Date.now(),
    nativePath,
    preStaged: true
  };
  // 桌面句柄是零拷贝兜底；原生文件丢失时仍能尝试原路径。
  if (file.customHandle) source.handle = file.customHandle;
  return source;
}

// 系统选择器给出真实路径或 Android content:// URI 时，由原生侧直接复制，
// 不再把整本书先读成 WebView Blob。
export async function stageNativePathSource(bookId: string, file: { nativePath?: string; nativeReference?: string; name: string; size?: number; lastModified?: number }) {
  if (!canUseNativeStorage()) throw new Error('原生存档不可用');
  const nativePath = file.nativePath as string;
  if (file.nativeReference) {
    return {
      kind: 'file',
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
      nativePath,
      nativeReference: file.nativeReference,
      preStaged: false
    };
  }
  const staged = isAndroidContentUri(nativePath)
    ? await stageNativeImportUri(bookId, nativePath, file.name)
    : await stageNativeImportPath(bookId, nativePath);
  const source = {
    kind: 'file',
    name: file.name,
    size: staged.size,
    lastModified: staged.modifiedMs || file.lastModified || Date.now(),
    nativePath: staged.nativePath,
    preStaged: true
  };
  return source;
}

export function makeFolderSource(folderName: string, files: Array<File & { customRelativePath?: string; webkitRelativePath?: string }>) {
  return {
    kind: 'folder',
    name: folderName,
    entries: files.map((f) => ({
      path: f.customRelativePath || f.webkitRelativePath || (folderName + '/' + f.name),
      size: f.size,
      lastModified: f.lastModified || Date.now(),
      blob: f
    }))
  };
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

function basename(path: unknown) {
  return String(path || '').split('/').pop() || 'source';
}

function withoutBlob(source: StoredSource) {
  const { blob, ...rest } = source;
  return rest;
}

async function readSourceBlob(source: StoredSource) {
  if (source.blob) return source.blob;
  if (!source.handle || !(await ensureReadPermission(source.handle))) return null;
  try {
    return await source.handle.getFile();
  } catch (err) {
    return null;
  }
}

async function sourceWithBlobCopy(source: StoredSource) {
  const blob = await readSourceBlob(source);
  if (!blob) return source;
  return {
    kind: source.kind,
    name: source.name,
    size: source.size,
    lastModified: source.lastModified,
    blob
  };
}

async function stageBlob(path: unknown, blob: Blob) {
  const opfsPath = await putFile(path, blob);
  try {
    const stored = await getFile(opfsPath);
    if (stored.size !== blob.size) {
      throw new Error(`OPFS 回读大小不一致：${stored.size} / ${blob.size}`);
    }
    return opfsPath;
  } catch (err) {
    await removeFile(opfsPath);
    throw err;
  }
}

// Tauri 平台优先落原生 AppData，容量只受磁盘限制；桌面句柄仍是零拷贝引用。
// EPUB / CBZ 已在导入前预存到 AppData，上面会直接复用，不重复复制。
async function stageSource(bookId: string, source: StoredSource) {
  if (source.kind === 'webdav') return normalizeRemoteBookSource(source);
  if (source.nativeReference || source.kind === 'managed') return source;
  // 桌面端句柄是零拷贝引用，跨重启可用；Android 的 content:// 句柄不可靠。
  if (source.preStaged && source.nativePath) {
    const { preStaged, ...staged } = source;
    return staged;
  }
  if (source.handle && !isAndroid) return withoutBlob(source);

  if (canUseNativeStorage()) {
    try {
      if (source.kind === 'folder') {
        const entries: StoredEntry[] = [];
        const list = source.entries || [];
        for (let i = 0; i < list.length; i++) {
          const entry = list[i];
          if (!entry.blob) {
            entries.push(entry);
            continue;
          }
          try {
            const nativePath = await putNativeFile(
              nativeFilePath(
                bookId,
                `files/${String(i + 1).padStart(3, '0')}/${basename(entry.path)}`
              ),
              entry.blob
            );
            entries.push({
              path: entry.path,
              size: entry.size,
              lastModified: entry.lastModified,
              nativePath
            });
          } catch (err) {
            console.warn('[HOMURA] 原生存档单文件写入失败，保留 IndexedDB Blob', entry.path, err);
            await removeNativeFile(
              nativeFilePath(
                bookId,
                `files/${String(i + 1).padStart(3, '0')}/${basename(entry.path)}`
              )
            );
            entries.push(entry);
          }
        }
        return { kind: 'folder', name: source.name, entries };
      }
      const fileBlob = await readSourceBlob(source);
      if (fileBlob) {
        const nativePath = await putNativeFile(
          nativeFilePath(bookId, `source/${source.name || 'source'}`),
          fileBlob
        );
        return {
          kind: 'file',
          name: source.name,
          size: fileBlob.size,
          lastModified: source.lastModified,
          nativePath
        };
      }
    } catch (err) {
      console.warn('[HOMURA] 原生文件存档写入失败，回落其他存档方式', err);
      await removeNativeBookDir(bookId);
    }
  }

  // Android 即使插件异常也不能再保存句柄；本次仍能读到 File 时必须留下 Blob 副本。
  if (isAndroid) return sourceWithBlobCopy(source);
  if (!canUseOPFS) return source;
  try {
    if (source.kind === 'folder') {
      const entries: StoredEntry[] = [];
      const list = source.entries || [];
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (!entry.blob) {
          entries.push(entry);
          continue;
        }
        try {
          const opfsPath = await stageBlob(
            `${bookId}/${String(i + 1).padStart(3, '0')}/${basename(entry.path)}`,
            entry.blob
          );
          entries.push({
            path: entry.path,
            size: entry.size,
            lastModified: entry.lastModified,
            opfsPath
          });
        } catch (err) {
          console.warn('[HOMURA] OPFS 单文件写入校验失败，保留 IndexedDB Blob', entry.path, err);
          entries.push(entry);
        }
      }
      return { kind: 'folder', name: source.name, entries };
    }
    if (source.blob) {
      const opfsPath = await stageBlob(`${bookId}/${source.name || 'source'}`, source.blob);
      return {
        kind: 'file',
        name: source.name,
        size: source.size,
        lastModified: source.lastModified,
        opfsPath
      };
    }
  } catch (err) {
    console.warn('[HOMURA] OPFS 写入或回读校验失败，回落到 IndexedDB Blob', err);
  }
  return source;
}

function createBookMeta(book: BookLike): BookMetadata {
  return {
    id: book.id,
    ...(book.remote ? { remote: true } : {}),
    type: book.type,
    format: book.format || null,
    title: book.title,
    author: book.author,
    favorite: !!book.favorite,
    pageCount: book.pageCount,
    addedAt: Date.now(),
    coverBlob: (book.coverBlob || null) as Blob | null
  } as unknown as Book;
}

// 失败时抛错，由调用方（shelf store）统一提示
interface PersistTiming { stageMs: number; coverMs: number; writeMs: number; idbMs: number; sqliteMs: number; [key: string]: number; }

export async function persistBook(book: BookLike, source: StoredSource, options: { timing?: PersistTiming | null; coverThumb?: unknown; [key: string]: unknown } = {}) {
  const timing = options.timing || null;
  // 封面解码和原文件暂存可以并行，避免导入多等一次缩略图生成。
  // 导入流水线会预先并发生成缩略图，这里直接复用结果，避免重复解码。
  const coverThumbTask = options.coverThumb !== undefined
    ? Promise.resolve(options.coverThumb)
    : createCoverThumbnail((book.coverBlob instanceof Blob ? book.coverBlob : null), undefined, (book.coverNative as { archivePath?: string; entryPath?: string } | null | undefined)).catch(() => null);
  const meta = createBookMeta(book);
  // 在用户触发导入时申请持久存储，避免配额压力下先清掉小体积的书架记录
  try {
    const persistence = await HomuraStore.requestPersistence();
    const stageStarted = timing ? nowMs() : 0;
    let staged;
    try {
      staged = await stageSource(book.id, source);
    } finally {
      if (timing) timing.stageMs += nowMs() - stageStarted;
    }
    const coverThumb = await coverThumbTask;
    if (coverThumb) meta.coverBlob = coverThumb as Blob;
    await HomuraStore.saveBook(meta, {
      ...staged, id: book.id, ...(source.managedStorageVersion ? { managedStorageVersion: source.managedStorageVersion } : {})
    } as BookSource, { timing });
    return { persistence };
  } catch (err) {
    // 元数据没有提交成功时，OPFS / AppData 里已暂存的文件都属于失败导入，必须一并回收。
    await Promise.allSettled([removeBookDir(book.id), removeNativeBookDir(book.id)]);
    throw err;
  }
}

// 批量导入的提交层：一次申请持久存储、一次 IndexedDB 事务、一次 SQLite 镜像。
// 单本暂存失败只影响该本；整批事务失败时清掉已暂存目录，由调用方逐本重试。
export async function persistBooks(items: Array<{ book: BookLike; source: StoredSource; coverThumb?: unknown }>, options: { timing?: PersistTiming | null; [key: string]: unknown } = {}) {
  const timing = options.timing || null;
  if (!items.length) return { persistence: null, saved: [], failed: [] };

  let persistence: unknown = null;
  try {
    persistence = await HomuraStore.requestPersistence();
  } catch (err) {
    console.warn('[HOMURA] 无法申请持久存储', err);
  }

  const entries: Array<{ book: BookLike; meta: BookMetadata; source: BookSource; preStaged: boolean }> = [];
  const failed: Array<{ book: BookLike; error: unknown }> = [];
  for (const item of items) {
    const { book, source } = item;
    try {
      const coverThumb = item.coverThumb !== undefined
        ? await Promise.resolve(item.coverThumb)
        : await createCoverThumbnail((book.coverBlob instanceof Blob ? book.coverBlob : null), undefined, (book.coverNative as { archivePath?: string; entryPath?: string } | null | undefined)).catch(() => null);
      const meta = createBookMeta(book);
      if (coverThumb) meta.coverBlob = coverThumb as Blob;
      const stageStarted = timing ? nowMs() : 0;
      let staged;
      try {
        staged = await stageSource(book.id, source);
      } finally {
        if (timing) timing.stageMs += nowMs() - stageStarted;
      }
      entries.push({
        book,
        meta,
        source: {
          ...staged, id: book.id, ...(source.managedStorageVersion ? { managedStorageVersion: source.managedStorageVersion } : {})
        } as BookSource,
        preStaged: !!source?.preStaged
      });
    } catch (err) {
      failed.push({ book, error: err });
      console.warn('[HOMURA] 本地存档暂存失败，已跳过', book.title, err);
      // 预存目录留给单本重试复用；最终仍失败时由调用方 discardParsedBook 回收。
      if (!source?.preStaged) {
        await Promise.allSettled([removeBookDir(book.id), removeNativeBookDir(book.id)]);
      }
    }
  }

  if (!entries.length) return { persistence, saved: [], failed };

  try {
    await HomuraStore.saveBooks(entries, { timing });
    return {
      persistence,
      saved: entries.map(entry => entry.book),
      failed
    };
  } catch (err) {
    // 预存的 EPUB / CBZ 目录由导入准备阶段创建，批事务失败后逐本重试还要复用。
    const cleanupEntries = entries.filter(entry => !entry.preStaged);
    await Promise.allSettled(cleanupEntries.flatMap(entry => [
      removeBookDir(entry.book.id),
      removeNativeBookDir(entry.book.id)
    ]));
    throw err;
  }
}

// 返回按添加时间倒序的书架数组；IndexedDB 不可用时返回 null
export async function restoreLibrary(): Promise<BookMetadata[] | null> {
  let metas: BookMetadata[] = [];
  try {
    metas = await HomuraStore.listBooks();
  } catch (err) {
    return null;
  }
  metas.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  return Promise.all(metas.map(async meta => {
    // SQLite 镜像不保存来源字段，从 IndexedDB 的云端引用恢复标记。
    let remote = meta.remote === true;
    if (!remote && meta.id.startsWith('webdav_')) {
      try { remote = ((await HomuraStore.getSource(meta.id)) as BookSource | null)?.kind === 'webdav'; } catch { remote = true; }
    }
    return {
      id: meta.id,
      ...(remote ? { remote: true, remoteShelf: true } : {}),
      type: meta.type,
      format: meta.format || null,
      title: meta.title,
      author: meta.author,
      favorite: !!meta.favorite,
      pageCount: meta.pageCount,
      ...(typeof meta.addedAt === 'number' ? { addedAt: meta.addedAt } : {}),
      ...(typeof meta.hasCover === 'boolean' ? { hasCover: meta.hasCover, hasCustomCover: meta.hasCustomCover === true } : {}),
      cover: (meta.customCoverBlob || meta.coverBlob) ? URL.createObjectURL((meta.customCoverBlob || meta.coverBlob) as Blob) : null,
      coverBlob: meta.coverBlob || null,
      customCoverBlob: meta.customCoverBlob || null,
      restored: true
    };
  }));
}

async function ensureReadPermission(handle: SourceFileHandle) {
  try {
    const opts = { mode: 'read' };
    if (await handle.queryPermission?.(opts) === 'granted') return true;
    if (await handle.requestPermission?.(opts) === 'granted') return true;
  } catch (err) {}
  return false;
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

async function loadOutlineForStoredPdf(
  bookId: string,
  source: StoredSource,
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
  source: StoredSource,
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

// 依次尝试原生 AppData、OPFS、原文件句柄、内嵌 Blob；前一层失效时继续用后一层。
async function resolveStoredFile(source: StoredSource, displayName: string) {
  const failures: Array<{ kind: string; path?: string; error: unknown }> = [];
  if (source.nativePath) {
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
  if (source.handle) {
    if (!(await ensureReadPermission(source.handle))) {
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

async function resolveFolderFiles(source: StoredSource, signal?: AbortSignal) {
  const files: File[] = [];
  const failures: Array<{ kind: string; path?: string; error: unknown }> = [];
  for (const entry of source.entries || []) {
    if (signal?.aborted) break;
    const resolved = await resolveStoredFile(entry as StoredSource, basename(entry.path));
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
    } catch (err) {}
    files.push(file);
  }
  return { files, failures };
}

async function buildLazyStoredFolderBook(bookId: string, source: StoredSource): Promise<{ book: Book | null; failures: Array<{ kind: string; path?: string; error: unknown }> }> {
  const entries = (source.entries || [])
    .filter((entry) => !isJunkImagePath(entry.path || entry.name || ''))
    .slice()
    .sort((a, b) => basename(a.path || a.name).localeCompare(basename(b.path || b.name), undefined, { numeric: true, sensitivity: 'base' }));
  if (!entries.length) return { book: null, failures: [] };

  // 先校验首张可读图片以快速发现丢失/权限失效目录，其余图片全部按需懒读，避免千页图集一次撑爆内存。
  const firstResolved = await resolveStoredFile(entries[0] as StoredSource, basename(entries[0].path || entries[0].name));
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
        const res = await resolveStoredFile(entry as StoredSource, basename(entry.path || entry.name));
        if (!res.file) throw new Error(sourceFailureMessage(entry as StoredSource, res.failures, false));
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

function sourceFailureMessage(source: StoredSource, failures: Array<{ kind?: string }>, isFolder: boolean) {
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

function restoreNativeMangaManifest(
  book: BookLike,
  source: StoredSource,
  manifest: { items: Array<{ index: number; width?: number; height?: number }> },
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
    nativeArchiveId,
    nativeArchivePath,
    nativeArchiveMode: mode
  };
}

export async function readStoredBook(
  metadata: BookMetadata,
  signal?: AbortSignal,
  onReadError?: (message: string) => void
): Promise<Book | null> {
  const book: Book = { ...metadata };
  requestBookCover(metadata);
  let source: StoredSource | null = null;
  let sourceError: unknown = null;
  try {
    source = (await HomuraStore.getSource(book.id)) as StoredSource | null;
  } catch (err) {
    sourceError = err;
  }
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

  if (source.kind === 'webdav') {
    const remote = normalizeRemoteBookSource(source);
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
          return null;
        }
        console.warn('[HOMURA] 原生 PDF 打开失败，回退 pdf.js 解析', err);
      }
    }
    if (!parsed && signal?.aborted) return null;
    if (!parsed && source.nativeReference) {
      const sourceName = source.name || '';
      const canStreamRange = /\.pdf$/i.test(sourceName)
        || /\.(mobi|prc|azw|azw3|kf8)$/i.test(sourceName)
        || ((isAndroid || !canUseNativeArchive()) && /\.(epub|cbz|zip)$/i.test(sourceName));
      if (canStreamRange) {
        const input = await openNativeReferenceSource(source.nativeReference, source);
        parsed = await parseRangeBook(input, sourceName, book.id, {
          metadataOnly: /\.pdf$/i.test(sourceName) && (hasStoredBookCover(book) || !!book.cover), signal
        });
        if (!parsed) {
          await input.close?.();
          return null;
        }
      }
    }
    // 原生 EPUB / CBZ 不需要把整个原文件读回 JS；允许恢复的失败才回退 Blob 解析。
    if (!parsed && source.nativePath && canUseNativeArchive()) {
      if (/\.epub$/i.test(source.name || '')) {
        if (isNativeMangaManifestValid(source.nativePageManifest)) {
          try {
            // 快路径仍要验证 ZipFile 会话；失败时按既有规则回退完整存档读取。
            await ensureNativeArchiveSession({
              nativeArchiveId: book.nativeArchiveId || book.id,
              nativeArchivePath: source.nativePath,
              nativeArchiveMode: 'document'
            });
            // 漫画页清单已包含页序与尺寸，恢复书架时不需要读正文。
            parsed = restoreNativeMangaManifest(book, source, source.nativePageManifest as { items: Array<{ index: number; width?: number; height?: number }> }) as unknown as Book;
          } catch (err) {
            if (!shouldFallbackNativeArchive(err)) {
              console.warn('[HOMURA] 漫画页清单对应的原生会话被安全或限额规则拒绝', err);
              return null;
            }
            console.warn('[HOMURA] 漫画页清单原生会话不可用，回退完整存档读取', err);
          }
        } else {
          try {
            parsed = (await parseEpubNativeArchive(source.nativePath, {
              id: book.id,
              name: source.name
            })) as unknown as Book;
          } catch (err) {
            if (!shouldFallbackNativeArchive(err)) {
              console.warn('[HOMURA] 原生 EPUB 被安全或限额规则拒绝，不再回退', err);
              return null;
            }
            console.warn('[HOMURA] 原生 EPUB 恢复失败，回退完整存档读取', err);
          }
        }
      } else if (/\.(cbz|zip)$/i.test(source.name || '')) {
        // 页清单已含页序与尺寸；冷启动只需重开 ZipFile，不必再扫描整本图片尺寸。
        if (isNativeMangaManifestValid(source.nativePageManifest)) {
          try {
            await ensureNativeArchiveSession({
              nativeArchiveId: book.nativeArchiveId || book.id,
              nativeArchivePath: source.nativePath,
              nativeArchiveMode: 'pages'
            });
            parsed = restoreNativeMangaManifest(
              book,
              source,
              source.nativePageManifest as { items: Array<{ index: number; width?: number; height?: number }> },
              'pages',
              'cbz'
            ) as unknown as Book;
          } catch (err) {
            if (!shouldFallbackNativeArchive(err)) {
              console.warn('[HOMURA] CBZ 页清单对应的原生会话被安全或限额规则拒绝', err);
              return null;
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
              return null;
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
          return null;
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
      try {
        const range = await openNativeStorageRangeSource(source.nativePath, source.size);
        const hasCover = hasStoredBookCover(book) || !!book.cover;
        parsed = await parseRangeBook(range, source.name || 'book.pdf', book.id, { metadataOnly: hasCover, signal });
      } catch (err) {
        if (signal?.aborted) return null;
        if ((source.size || 0) > 128 * 1024 * 1024) {
          console.warn('[HOMURA] 大型原生 PDF 分块打开失败，跳过整本回退', book.id, err);
          return null;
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
          return null;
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
          return null;
        }
      }
      const { file, failures } = await resolveStoredFile(source, source.name || 'book');
      if (signal?.aborted) return null;
      logSourceFailures(book.id, failures);
      if (!file) {
        console.warn('[HOMURA] 原文件恢复失败', sourceFailureMessage(source, failures, false));
        return null;
      }
      try {
        parsed = (await parseStoredFile(file, {
          id: book.id,
          signal,
          skipPdfCover: hasStoredBookCover(book) || !!book.cover
        })) as unknown as Book;
      } catch (err) {
        console.error('[HOMURA] 本地存档解析失败', err);
        return null;
      }
      if (!parsed) {
        if (!isStoredFileFormatSupported(file)) {
          console.warn('[HOMURA] 无法识别本地存档格式', file.name);
        }
        return null;
      }
    }
  }

  if (!parsed) return null;
  const nativePageManifest = createNativeMangaManifest(parsed);
  if (!signal?.aborted && nativePageManifest && source.nativePath && !isNativeMangaManifestValid(source.nativePageManifest)) {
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
