/* ============================================================================
   HOMURA · Book Repository（合集仓储与统一资源回收生命周期）
   ----------------------------------------------------------------------------
   收口书目元数据裁剪、导入来源暂存与落盘、冷启动恢复、删除/清空、重连源文件、
   保留智能存档、未使用原生授权释放以及提交后的统一资源回收与生命周期广播。
   底层 IndexedDB 单事务提交与 SQLite 脏镜像仍由 HomuraStore 负责。
   ========================================================================== */

import type { Book, BookMetadata, BookSource, Collection } from '../types.ts';
import { ensureReadPermission, verifyReplacementBookSource } from './bookSourceOpen.ts';
import { createCoverThumbnail } from './coverThumb.ts';
import { makeManagedNovelSource } from './managedBook.ts';
import { runShelfMutation } from './mutationQueue.ts';
import {
  isAndroidContentUri,
  stageNativeImportPath,
  stageNativeImportUri
} from './nativeImport.ts';
import {
  fingerprintNativeReference,
  nativeReferencesOf,
  pickNativeReferenceFiles,
  releaseNativeReferences
} from './nativeReference.ts';
import {
  canUseNativeStorage,
  nativeFilePath,
  putNativeFile,
  removeNativeBookDir,
  removeNativeFile
} from './nativeStorage.ts';
import { getFile, putFile, removeBookDir, removeFile } from './opfs.ts';
import { canUseOPFS, isAndroid } from './platform.ts';
import { readingStats } from './readingStats.ts';
import { hasOfflineRemoteCopy, isRemoteBookId, isRemoteBookSource, normalizeGDriveBookSource, normalizeOneDriveBookSource, normalizeRemoteBookSource } from './remoteBookSource.ts';
import { remoteRangeCache } from './remoteRangeCache.ts';
import {
  forgetSmartArchive,
  forgetSmartReading,
  loadSmartArchive
} from './smartStorageRuntime.ts';
import { HomuraStore, type BookCovers } from './storage.ts';
import { fingerprintSource } from './syncIdentity.ts';

export type { BookCovers };

export type BookLifecycleEvent =
  | { type: 'book-deleted'; bookId: string }
  | { type: 'shelf-cleared' }
  | { type: 'source-changed'; bookId: string };

export type BookLifecycleListener = (event: BookLifecycleEvent) => void;

export interface PersistTiming {
  stageMs: number;
  coverMs: number;
  writeMs: number;
  idbMs: number;
  sqliteMs: number;
  [key: string]: number;
}

export interface BookRepositoryMutationOptions<Context = void> {
  runExclusive?: <T>(action: () => Promise<T>) => Promise<T>;
  onCommitted?: Context extends void ? () => void : (context: Context) => void;
}

type BookRepositoryStore = Pick<
  typeof HomuraStore,
  | 'requestPersistence'
  | 'saveBook'
  | 'saveBooks'
  | 'listBooks'
  | 'readBookCovers'
  | 'updateBookCover'
  | 'updateBookMeta'
  | 'updateBookFavorite'
  | 'getSource'
  | 'listNativeReferences'
  | 'replaceBookSource'
  | 'listCollections'
  | 'saveCollections'
  | 'clearProgress'
  | 'deleteProgress'
  | 'deleteBook'
  | 'clear'
  | 'estimateStorage'
  | 'readSyncSnapshot'
>;

export interface BookRepositoryPorts {
  store: BookRepositoryStore;
  runMutation: <T>(action: () => Promise<T>) => Promise<T>;
  ensureReadPermission: typeof ensureReadPermission;
  verifyReplacementBookSource: typeof verifyReplacementBookSource;
  createCoverThumbnail: typeof createCoverThumbnail;
  canUseNativeStorage: typeof canUseNativeStorage;
  nativeFilePath: typeof nativeFilePath;
  putNativeFile: typeof putNativeFile;
  removeNativeBookDir: typeof removeNativeBookDir;
  removeNativeFile: typeof removeNativeFile;
  getOpfsFile: typeof getFile;
  putOpfsFile: typeof putFile;
  removeBookDir: typeof removeBookDir;
  removeOpfsFile: typeof removeFile;
  isAndroid: boolean | (() => boolean);
  canUseOPFS: boolean | (() => boolean);
  loadSmartArchive: typeof loadSmartArchive;
  forgetSmartArchive: typeof forgetSmartArchive;
  forgetSmartReading: typeof forgetSmartReading;
  fingerprintSource: typeof fingerprintSource;
  fingerprintNativeReference: typeof fingerprintNativeReference;
  nativeReferencesOf: typeof nativeReferencesOf;
  pickNativeReferenceFiles: typeof pickNativeReferenceFiles;
  releaseNativeReferences: typeof releaseNativeReferences;
  makeManagedNovelSource: typeof makeManagedNovelSource;
  evictRemoteRange: (bookId: string) => Promise<void> | void;
  clearRemoteRange: () => Promise<void> | void;
  clearDailyReadingEntries: () => Promise<void>;
}

const METADATA_FIELDS = [
  'id', 'title', 'type', 'format', 'cover', 'coverBlob', 'customCoverBlob',
  'hasCover', 'hasCustomCover', 'author', 'path', 'name', 'size', 'pageCount',
  'remote', 'remoteShelf', 'offlineCached', 'offlineSize', 'restored', 'collectionId', 'favorite', 'isFavorite',
  'addedAt', 'updatedAt', 'lastReadAt'
] as const satisfies readonly (keyof BookMetadata)[];

export function toBookMetadata(book: BookMetadata): BookMetadata {
  return Object.fromEntries(METADATA_FIELDS.filter(key => key in book).map(key => [key, book[key]])) as BookMetadata;
}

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
  return {
    kind: 'file',
    name: file.name,
    size: staged.size,
    lastModified: staged.modifiedMs || file.lastModified || Date.now(),
    nativePath: staged.nativePath,
    preStaged: true
  };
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

function basename(path: unknown) {
  return String(path || '').split('/').pop() || 'source';
}

function withoutBlob(source: StoredSource) {
  const { blob, ...rest } = source;
  return rest;
}

function createBookMeta(book: BookLike): BookMetadata {
  return {
    id: book.id,
    ...(book.remote ? { remote: true } : {}),
    ...(book.offlineCached ? { offlineCached: true } : {}),
    ...(typeof book.offlineSize === 'number' && Number.isSafeInteger(book.offlineSize) && book.offlineSize >= 0 ? { offlineSize: book.offlineSize } : {}),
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

function resolveFlag(flag: boolean | (() => boolean)) {
  return typeof flag === 'function' ? flag() : flag;
}

const defaultPorts: BookRepositoryPorts = {
  // 保持对象引用，避免初始化时快照方法导致测试 monkey-patch 失效。
  store: HomuraStore,
  runMutation: runShelfMutation,
  ensureReadPermission,
  verifyReplacementBookSource,
  createCoverThumbnail,
  canUseNativeStorage,
  nativeFilePath,
  putNativeFile,
  removeNativeBookDir,
  removeNativeFile,
  getOpfsFile: getFile,
  putOpfsFile: putFile,
  removeBookDir,
  removeOpfsFile: removeFile,
  isAndroid,
  canUseOPFS,
  loadSmartArchive,
  forgetSmartArchive,
  forgetSmartReading,
  fingerprintSource,
  fingerprintNativeReference,
  nativeReferencesOf,
  pickNativeReferenceFiles,
  releaseNativeReferences,
  makeManagedNovelSource,
  evictRemoteRange: (bookId: string) => remoteRangeCache.evictBook(bookId),
  clearRemoteRange: () => remoteRangeCache.clear(),
  clearDailyReadingEntries: () => readingStats.clear().then(() => undefined)
};

export function createBookRepository(overrides: Partial<BookRepositoryPorts> = {}) {
  const ports: BookRepositoryPorts = { ...defaultPorts, ...overrides };
  const listeners = new Set<BookLifecycleListener>();

  function onBookLifecycle(listener: BookLifecycleListener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function emitLifecycle(event: BookLifecycleEvent) {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (err) {
        console.warn('[HOMURA] 书库生命周期回调执行失败', event.type, err);
      }
    }
  }

  async function readSourceBlob(source: StoredSource) {
    if (source.blob) return source.blob;
    if (!source.handle || !(await ports.ensureReadPermission(source.handle))) return null;
    try {
      return await source.handle.getFile();
    } catch {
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
    const opfsPath = await ports.putOpfsFile(path, blob);
    try {
      const stored = await ports.getOpfsFile(opfsPath);
      if (stored.size !== blob.size) {
        throw new Error(`OPFS 回读大小不一致：${stored.size} / ${blob.size}`);
      }
      return opfsPath;
    } catch (err) {
      await ports.removeOpfsFile(opfsPath);
      throw err;
    }
  }

  // Tauri 平台优先落原生 AppData，容量只受磁盘限制；桌面句柄仍是零拷贝引用。
  // EPUB / CBZ 已在导入前预存到 AppData，上面会直接复用，不重复复制。
  async function stageSource(bookId: string, source: StoredSource) {
    if (source.kind === 'webdav') return normalizeRemoteBookSource(source);
    if (source.kind === 'gdrive') return normalizeGDriveBookSource(source);
    if (source.kind === 'onedrive') return normalizeOneDriveBookSource(source);
    if (source.nativeReference || source.kind === 'managed') return source;
    // 桌面端句柄是零拷贝引用，跨重启可用；Android 的 content:// 句柄不可靠。
    if (source.preStaged && source.nativePath) {
      const { preStaged, ...staged } = source;
      return staged;
    }
    if (source.handle && !resolveFlag(ports.isAndroid)) return withoutBlob(source);

    if (ports.canUseNativeStorage()) {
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
              const nativePath = await ports.putNativeFile(
                ports.nativeFilePath(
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
              await ports.removeNativeFile(
                ports.nativeFilePath(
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
          const nativePath = await ports.putNativeFile(
            ports.nativeFilePath(bookId, `source/${source.name || 'source'}`),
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
        await ports.removeNativeBookDir(bookId);
      }
    }

    // Android 即使插件异常也不能再保存句柄；本次仍能读到 File 时必须留下 Blob 副本。
    if (resolveFlag(ports.isAndroid)) return sourceWithBlobCopy(source);
    if (!resolveFlag(ports.canUseOPFS)) return source;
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

  // 失败时抛错，由调用方（shelf store）统一提示
  async function persistBook(book: BookLike, source: StoredSource, options: { timing?: PersistTiming | null; coverThumb?: unknown; [key: string]: unknown } = {}) {
    const timing = options.timing || null;
    // 封面解码和原文件暂存可以并行，避免导入多等一次缩略图生成。
    // 导入流水线会预先并发生成缩略图，这里直接复用结果，避免重复解码。
    const coverThumbTask = options.coverThumb !== undefined
      ? Promise.resolve(options.coverThumb)
      : ports.createCoverThumbnail((book.coverBlob instanceof Blob ? book.coverBlob : null), undefined, (book.coverNative as { archivePath?: string; entryPath?: string } | null | undefined)).catch(() => null);
    const meta = createBookMeta(book);
    // 在用户触发导入时申请持久存储，避免配额压力下先清掉小体积的书架记录
    try {
      const persistence = await ports.store.requestPersistence();
      const stageStarted = timing ? nowMs() : 0;
      let staged;
      try {
        staged = await stageSource(book.id, source);
      } finally {
        if (timing) timing.stageMs += nowMs() - stageStarted;
      }
      const coverThumb = await coverThumbTask;
      if (coverThumb) meta.coverBlob = coverThumb as Blob;
      await ports.store.saveBook(meta, {
        ...staged, id: book.id, ...(source.managedStorageVersion ? { managedStorageVersion: source.managedStorageVersion } : {})
      } as BookSource, { timing });
      return { persistence };
    } catch (err) {
      // 元数据没有提交成功时，OPFS / AppData 里已暂存的文件都属于失败导入，必须一并回收。
      await Promise.allSettled([ports.removeBookDir(book.id), ports.removeNativeBookDir(book.id)]);
      throw err;
    }
  }

  // 批量导入的提交层：一次申请持久存储、一次 IndexedDB 事务、一次 SQLite 镜像。
  // 单本暂存失败只影响该本；整批事务失败时清掉已暂存目录，由调用方逐本重试。
  async function persistBooks(items: Array<{ book: BookLike; source: StoredSource; coverThumb?: unknown }>, options: { timing?: PersistTiming | null; [key: string]: unknown } = {}) {
    const timing = options.timing || null;
    if (!items.length) return { persistence: null, saved: [], failed: [] };

    let persistence: unknown = null;
    try {
      persistence = await ports.store.requestPersistence();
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
          : await ports.createCoverThumbnail((book.coverBlob instanceof Blob ? book.coverBlob : null), undefined, (book.coverNative as { archivePath?: string; entryPath?: string } | null | undefined)).catch(() => null);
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
          await Promise.allSettled([ports.removeBookDir(book.id), ports.removeNativeBookDir(book.id)]);
        }
      }
    }

    if (!entries.length) return { persistence, saved: [], failed };

    try {
      await ports.store.saveBooks(entries, { timing });
      return {
        persistence,
        saved: entries.map(entry => entry.book),
        failed
      };
    } catch (err) {
      // 预存的 EPUB / CBZ 目录由导入准备阶段创建，批事务失败后逐本重试还要复用。
      const cleanupEntries = entries.filter(entry => !entry.preStaged);
      await Promise.allSettled(cleanupEntries.flatMap(entry => [
        ports.removeBookDir(entry.book.id),
        ports.removeNativeBookDir(entry.book.id)
      ]));
      throw err;
    }
  }

  // 返回按添加时间倒序的书架数组；IndexedDB 不可用时返回 null
  async function restoreLibrary(): Promise<BookMetadata[] | null> {
    let metas: BookMetadata[] = [];
    try {
      metas = await ports.store.listBooks();
    } catch {
      return null;
    }
    metas.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    return Promise.all(metas.map(async meta => {
      // SQLite 镜像不保存来源与离线副本字段，从 IndexedDB 的云端引用恢复标记。
      let remote = meta.remote === true;
      let offlineCached = meta.offlineCached === true;
      let offlineSize = typeof meta.offlineSize === 'number' && Number.isSafeInteger(meta.offlineSize) && meta.offlineSize >= 0
        ? meta.offlineSize
        : undefined;
      let loadedSource: BookSource | null | undefined;
      const loadSource = async () => {
        if (loadedSource !== undefined) return loadedSource;
        try {
          loadedSource = (await ports.store.getSource(meta.id)) as BookSource | null;
        } catch {
          loadedSource = null;
        }
        return loadedSource;
      };
      if (!remote && isRemoteBookId(meta.id)) {
        try {
          const src = (await ports.store.getSource(meta.id)) as BookSource | null;
          loadedSource = src;
          remote = isRemoteBookSource(src);
        } catch {
          remote = true;
        }
      }
      if (remote && (!offlineCached || offlineSize === undefined)) {
        const src = await loadSource();
        if (hasOfflineRemoteCopy(src)) {
          offlineCached = true;
          if (typeof src?.offlineSize === 'number' && Number.isSafeInteger(src.offlineSize) && src.offlineSize >= 0) {
            offlineSize = src.offlineSize;
          }
        }
      }
      return {
        id: meta.id,
        ...(remote ? { remote: true, remoteShelf: true } : {}),
        ...(offlineCached ? { offlineCached: true } : {}),
        ...(offlineSize !== undefined ? { offlineSize } : {}),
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

  // 无锁版本，仅在已处于互斥队列内的操作中调用，避免与 mutationQueue 重入死锁。
  async function releaseUnusedReferences(tokens: Iterable<string>) {
    const requested = new Set(tokens);
    if (!requested.size) return;
    const remaining = await ports.store.listNativeReferences();
    await ports.releaseNativeReferences([...requested].filter(token => !remaining.has(token)));
  }

  // 带锁版本，供互斥队列外的 UI / 导入收尾流程释放未使用的授权。
  function releaseUnusedImportReferences(tokens: Iterable<string>) {
    const requested = Array.from(tokens);
    if (!requested.length) return Promise.resolve();
    return ports.runMutation(() => releaseUnusedReferences(requested));
  }

  async function deleteBook(id: string, options: BookRepositoryMutationOptions<{ previous: BookSource | null }> = {}) {
    const runExclusive = options.runExclusive ?? ports.runMutation;
    return runExclusive(async () => {
      const previous = await ports.store.getSource(id).catch(() => null) as BookSource | null;
      await ports.store.deleteBook(id);
      options.onCommitted?.({ previous });
      emitLifecycle({ type: 'book-deleted', bookId: id });
      const hasOfflineCopy = hasOfflineRemoteCopy(previous);
      await Promise.allSettled([
        ...(hasOfflineCopy ? [ports.removeNativeBookDir(id), ports.removeBookDir(id)] : []),
        ports.forgetSmartReading(id),
        releaseUnusedReferences(ports.nativeReferencesOf(previous)),
        ports.evictRemoteRange(id)
      ]);
      return { previous };
    });
  }

  async function clearShelf(options: BookRepositoryMutationOptions = {}) {
    const runExclusive = options.runExclusive ?? ports.runMutation;
    return runExclusive(async () => {
      // 清空与导入共用互斥队列；清空完成后才允许下一批文件写入存储。
      const tokens = await ports.store.listNativeReferences().catch(() => new Set<string>());
      await ports.store.clear();
      options.onCommitted?.();
      emitLifecycle({ type: 'shelf-cleared' });
      await Promise.allSettled([
        ports.forgetSmartReading(),
        releaseUnusedReferences(tokens),
        ports.clearRemoteRange(),
        ports.clearDailyReadingEntries()
      ]);
    });
  }

  async function relinkBookSource(book: BookMetadata) {
    const [file] = await ports.pickNativeReferenceFiles(false);
    if (!file) return false;
    return ports.runMutation(async () => {
      let replaced = false;
      try {
        const previous = await ports.store.getSource(book.id) as BookSource | null;
        if (!previous || previous.kind === 'folder' || previous.kind === 'webdav' || previous.kind === 'gdrive' || previous.kind === 'onedrive') {
          throw new Error('此书不支持重新定位单个文件');
        }
        const expected = previous.contentFingerprint || await ports.fingerprintSource(previous);
        const contentFingerprint = await ports.fingerprintNativeReference(file.nativeReference);
        if (contentFingerprint !== expected) throw new Error('选中的文件与书架中的原书内容不同');
        const next = {
          kind: 'file',
          // 用已有名称保留格式判定，即使用户改了同一份文件的文件名。
          name: previous.name || file.name,
          size: file.size,
          lastModified: file.lastModified,
          nativePath: file.nativePath,
          nativeReference: file.nativeReference,
          contentFingerprint
        };
        await ports.verifyReplacementBookSource(next);
        await ports.store.replaceBookSource(book.id, next);
        replaced = true;
        emitLifecycle({ type: 'source-changed', bookId: book.id });
        await Promise.allSettled([
          ports.forgetSmartArchive(book.id),
          ports.removeNativeBookDir(book.id),
          ports.removeBookDir(book.id),
          releaseUnusedReferences(ports.nativeReferencesOf(previous))
        ]);
        return true;
      } finally {
        if (!replaced) await ports.releaseNativeReferences([file.nativeReference]).catch(error => {
          console.warn('[HOMURA] 释放未使用的重新定位授权失败', error);
        });
      }
    });
  }

  async function keepSmartArchive(book: BookMetadata) {
    return ports.runMutation(async () => {
      const previous = await ports.store.getSource(book.id) as BookSource | null;
      if (!previous) return false;
      const archive = await ports.loadSmartArchive(book.id, previous);
      if (!archive) return false;
      await ports.store.replaceBookSource(book.id, ports.makeManagedNovelSource(previous, archive));
      emitLifecycle({ type: 'source-changed', bookId: book.id });
      await ports.forgetSmartArchive(book.id).catch(error => console.warn('[HOMURA] 回收临时阅读存档失败', error));
      await releaseUnusedReferences(ports.nativeReferencesOf(previous)).catch(error => console.warn('[HOMURA] 释放导入授权失败', error));
      return true;
    });
  }

  return {
    onBookLifecycle,
    persistBook,
    persistBooks,
    restoreLibrary,
    deleteBook,
    clearShelf,
    releaseUnusedReferences,
    releaseUnusedImportReferences,
    relinkBookSource,
    keepSmartArchive,
    listCollections: () => ports.store.listCollections(),
    saveCollections: (items: Collection[]) => ports.store.saveCollections(items),
    clearProgress: () => ports.store.clearProgress(),
    deleteProgress: (id: string) => ports.store.deleteProgress(id),
    updateBookMeta: (id: string, patch: Partial<BookMetadata>) => ports.store.updateBookMeta(id, patch),
    updateBookCover: (id: string, blob: Blob | null) => ports.store.updateBookCover(id, blob),
    updateBookFavorite: (id: string, favorite: boolean) => ports.store.updateBookFavorite(id, favorite),
    readBookCovers: (id: string) => ports.store.readBookCovers(id),
    readSyncSnapshot: () => ports.store.readSyncSnapshot(),
    getSource: (id: string) => ports.store.getSource(id),
    replaceBookSource: (id: string, source: BookSource) => ports.store.replaceBookSource(id, source),
    estimateStorage: () => ports.store.estimateStorage()
  };
}

export const bookRepository = createBookRepository();

export const onBookLifecycle = bookRepository.onBookLifecycle;
export const persistBook = bookRepository.persistBook;
export const persistBooks = bookRepository.persistBooks;
export const restoreLibrary = bookRepository.restoreLibrary;
export const releaseUnusedReferences = bookRepository.releaseUnusedReferences;
export const releaseUnusedImportReferences = bookRepository.releaseUnusedImportReferences;
export const relinkBookSource = bookRepository.relinkBookSource;
export const keepSmartArchive = bookRepository.keepSmartArchive;
