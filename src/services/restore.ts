/* ============================================================================
   HOMURA · 本地存档（暂存与书架恢复）
   ----------------------------------------------------------------------------
   负责把导入来源暂存到 AppData / OPFS / IndexedDB 并提交书架持久化，
   以及冷启动时恢复轻量书架元数据。打开阅读会话统一走 bookSourceOpen.ts。
   ========================================================================== */

import type { Book, BookMetadata, BookSource } from '../types.ts';
import { ensureReadPermission } from './bookSourceOpen.ts';
import { createCoverThumbnail } from './coverThumb.ts';
import {
  isAndroidContentUri,
  stageNativeImportPath,
  stageNativeImportUri
} from './nativeImport.ts';
import {
  canUseNativeStorage,
  nativeFilePath,
  putNativeFile,
  removeNativeBookDir,
  removeNativeFile
} from './nativeStorage.ts';
import { getFile, putFile, removeBookDir, removeFile } from './opfs.ts';
import { canUseOPFS, isAndroid } from './platform.ts';
import { normalizeRemoteBookSource } from './remoteBookSource.ts';
import { HomuraStore } from './storage.ts';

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
  } catch {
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
