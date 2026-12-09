/* ============================================================================
   HOMURA 书架本地存档
   ----------------------------------------------------------------------------
   IndexedDB 始终保存完整书目、原始文件来源、封面与进度，是数据存在性的最终
   依据；Tauri 环境额外把书目、书库、封面缩略图与进度镜像到 SQLite。

   books    : 书架元数据（标题 / 类型 / 页数 / 封面 Blob）
   sources  : 原始文件。桌面端优先存 FileSystemFileHandle（不占浏览器配额）；
              Android 存原生 AppData 相对路径，其余平台存 OPFS 或 IndexedDB Blob。
   progress : 每本书的阅读进度（页码索引 / 总页数 / 比例）

   IndexedDB 与 SQLite 各自在事务内记录镜像版本。进程在两次提交之间退出时，
   下次启动会从 IndexedDB 重建镜像；dirty 标记也用于兼容旧版本。
   浏览器禁用 IndexedDB（例如直接 file:// 打开）时自动降级为纯内存模式。
   ========================================================================== */

import { moveCollectionBooks } from './collections.ts';
import { removeBookDir, clearAll } from './opfs.ts';
import { clearNativeSources, removeNativeBookDir } from './nativeStorage.ts';
import { canUseNativeBridge, disableNativeFeature } from './nativeRuntime.ts';
import {
  canUseNativeMetadata,
  clearNativeMetadata,
  clearNativeProgress,
  deleteNativeBook,
  loadNativeBookCovers,
  loadNativeMetadata,
  replaceNativeMetadata,
  saveNativeCollections,
  saveNativeProgress,
  upsertNativeBook,
  upsertNativeBooks,
  type MetadataRevision
} from './nativeMetadata.ts';
import type { BookMetadata, BookSource, Collection, ReadingProgress } from '../types.ts';
import { localSnapshotSignature, replacePortableProgress, type SyncLocalSnapshot } from './syncSnapshot.ts';
import { nativeReferencesOf } from './nativeReference.ts';

const metadataListeners = new Set<() => void>();
export function subscribeMetadataChanges(listener: () => void) {
  metadataListeners.add(listener);
  return () => { metadataListeners.delete(listener); };
}
function notifyMetadataChanges() {
  for (const listener of metadataListeners) {
    try { listener(); } catch (error) { console.warn('[HOMURA] 同步状态刷新失败', error); }
  }
}

const nowMs = typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? () => performance.now()
  : () => Date.now();

export interface BookCovers {
  coverBlob: Blob | null;
  customCoverBlob: Blob | null;
}

function bookCovers(book: BookMetadata): BookCovers {
  return {
    coverBlob: book.coverBlob instanceof Blob && book.coverBlob.size > 0 ? book.coverBlob : null,
    customCoverBlob: book.customCoverBlob instanceof Blob && book.customCoverBlob.size > 0 ? book.customCoverBlob : null
  };
}

function withoutCoverBlobs(book: BookMetadata): BookMetadata {
  const { coverBlob, customCoverBlob, ...summary } = book;
  return {
    ...summary,
    hasCover: book.hasCover === true || (coverBlob instanceof Blob && coverBlob.size > 0),
    hasCustomCover: book.hasCustomCover === true || (customCoverBlob instanceof Blob && customCoverBlob.size > 0)
  };
}

export const HomuraStore = (() => {
  const DB_NAME = 'homura_shelf';
  const DB_VERSION = 4;
  const STORE_BOOKS = 'books';
  const STORE_SOURCES = 'sources';
  const STORE_PROGRESS = 'progress';
  const STORE_COLLECTIONS = 'collections';
  const STORE_METADATA = 'metadata';
  const REVISION_ID = 'mirrorRevision';
  const NATIVE_DIRTY_KEY = 'homura-native-metadata-dirty';
  /** 逐本书维度写入的计时器（仅诊断用）；调用方可传任意数值字段 */
  interface SaveTiming {
    idbMs: number;
    sqliteMs: number;
    [key: string]: number;
  }
  /** SQLite 元数据的内存镜像快照 */
  interface MetadataSnapshot {
    books: BookMetadata[];
    collections: Collection[];
    progress: ReadingProgress[];
    revision: string | null;
  }
  /** saveBooks 的整批条目 */
  interface SaveEntry {
    meta: BookMetadata;
    source: BookSource;
  }
  let dbPromise: Promise<IDBDatabase> | null = null;
  let disabled = false;
  let nativeSnapshot: MetadataSnapshot | null = null;
  let nativeSnapshotPromise: Promise<MetadataSnapshot | null> | null = null;
  let nativeWriteQueue: Promise<unknown> = Promise.resolve();
  let pendingMetadataWrites = 0;
  let nativeDirtyMemory = false;
  let nativeMirrorFailed = false;
  let nativeRebuildRequired = false;
  let nativeWriteVersion = 0;

  function newRevision() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function openDb(): Promise<IDBDatabase> {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('IndexedDB 不可用'));
        return;
      }
      let blockedWarned = false;
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_BOOKS)) db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(STORE_SOURCES)) db.createObjectStore(STORE_SOURCES, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(STORE_PROGRESS)) db.createObjectStore(STORE_PROGRESS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(STORE_COLLECTIONS)) db.createObjectStore(STORE_COLLECTIONS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(STORE_METADATA)) {
          const metadata = db.createObjectStore(STORE_METADATA, { keyPath: 'id' });
          metadata.put({ id: REVISION_ID, value: newRevision() });
        }
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => {
          req.result.close();
          dbPromise = null;
        };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
      req.onblocked = () => {
        if (blockedWarned) return;
        blockedWarned = true;
        console.warn('[HomuraStore] IndexedDB 升级被其它标签页占用，等待旧连接关闭');
      };
    }).catch(err => {
      disabled = true;
      console.warn('[HomuraStore] ' + err.message);
      throw err;
    });
    return dbPromise!;
  }

  function run(storeName: string, mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest | null | undefined) {
    if (disabled) return Promise.resolve(undefined);
    return openDb().then(db => new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const req = action(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  async function commitMetadata<T>(
    stores: string[],
    apply: (tx: IDBTransaction, abort: (error: Error) => void) => () => T
  ) {
    const db = await openDb();
    return new Promise<{ value: T; revision: MetadataRevision }>((resolve, reject) => {
      const next = newRevision();
      const tx = db.transaction([...stores, STORE_METADATA], 'readwrite');
      let failure: unknown;
      const abort = (error: unknown) => {
        failure = error;
        tx.abort();
      };
      tx.onerror = tx.onabort = () => reject(failure || tx.error || new Error('本地元数据保存失败'));
      try {
        const metadata = tx.objectStore(STORE_METADATA);
        const previous = metadata.get(REVISION_ID);
        metadata.put({ id: REVISION_ID, value: next });
        const result = apply(tx, abort);
        tx.oncomplete = () => resolve({ value: result(), revision: { previous: previous.result?.value ?? null, next } });
      } catch (error) {
        abort(error);
      }
    });
  }

  function idbSaveBooks(entries: SaveEntry[]) {
    if (disabled) return Promise.reject(new Error('IndexedDB 不可用'));
    return commitMetadata([STORE_BOOKS, STORE_SOURCES], tx => {
      const books = tx.objectStore(STORE_BOOKS);
      const sources = tx.objectStore(STORE_SOURCES);
      for (const entry of entries) {
        books.put(entry.meta);
        sources.put(entry.source);
      }
      return () => undefined;
    });
  }

  function idbListBooks() {
    return run(STORE_BOOKS, 'readonly', (store) => store.getAll()).then((list) => (list as BookMetadata[]) || []);
  }

  function idbGetBook(id: string) {
    return run(STORE_BOOKS, 'readonly', (store) => store.get(id)).then((meta) => (meta as BookMetadata | undefined) || null);
  }

  function idbUpdateBook(id: string, patch: Partial<BookMetadata>) {
    if (disabled) return Promise.reject(new Error('本地存储不可用，书本信息未保存'));
    return commitMetadata([STORE_BOOKS], (tx, abort) => {
      const store = tx.objectStore(STORE_BOOKS);
      let updated: BookMetadata;
      const req = store.get(id);
      req.onsuccess = () => {
        if (!req.result) {
          abort(new Error('书本尚未保存，请稍后重试'));
          return;
        }
        updated = { ...req.result, ...patch };
        store.put(updated);
      };
      return () => updated;
    });
  }

  function idbGetSource(id: string) {
    return run(STORE_SOURCES, 'readonly', (store) => store.get(id));
  }

  function idbPatchSource(
    id: string,
    patch: Record<string, unknown>,
    errorLabel: string,
    expectedReference?: string
  ) {
    if (disabled) return Promise.reject(new Error(`本地存储不可用，${errorLabel}`));
    return openDb().then(db => new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SOURCES, 'readwrite');
      const store = tx.objectStore(STORE_SOURCES);
      let found = false;
      const req = store.get(id);
      req.onsuccess = () => {
        if (!req.result) return;
        if (expectedReference !== undefined && req.result.nativeReference !== expectedReference) return;
        found = true;
        store.put({ ...req.result, ...patch });
      };
      tx.oncomplete = () => found ? resolve() : reject(new Error(
        expectedReference === undefined ? '书目来源不存在' : '书目来源已移除或替换'
      ));
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  function idbUpdateSourceManifest(id: string, nativePageManifest: unknown) {
    return idbPatchSource(id, { nativePageManifest }, '书页清单未保存');
  }

  function idbUpdateSourcePdfOutline(id: string, pdfOutline: unknown) {
    return idbPatchSource(id, { pdfOutline }, '书签目录未保存');
  }

  function idbListCollections() {
    return run(STORE_COLLECTIONS, 'readonly', (store) => store.getAll()).then((list) => (list as Collection[]) || []);
  }

  function idbSaveCollections(collections: Collection[]) {
    if (disabled) return Promise.reject(new Error('IndexedDB 不可用，书库无法保存'));
    return commitMetadata([STORE_BOOKS, STORE_COLLECTIONS], tx => {
      const store = tx.objectStore(STORE_COLLECTIONS);
      const books = tx.objectStore(STORE_BOOKS).getAllKeys();
      let saved: Collection[];
      books.onsuccess = () => {
        const ids = new Set(books.result);
        saved = collections.map(item => ({
          ...item,
          bookIds: item.bookIds.filter(id => ids.has(id) || id.startsWith('demo_'))
        }));
        store.clear();
        saved.forEach(item => store.put(item));
      };
      return () => saved;
    });
  }

  function idbSaveProgress(id: string, record: ReadingProgress, elapsedMs: number) {
    return commitMetadata([STORE_PROGRESS], tx => {
      const store = tx.objectStore(STORE_PROGRESS);
      const previous = store.get(id);
      let merged = record;
      previous.onsuccess = () => {
        const previousDuration = (previous.result as ReadingProgress | undefined)?.readingDurationMs ?? 0;
        if (previousDuration || record.readingDurationMs || elapsedMs) {
          // 同一本书的多个会话以事务内的时长为基数，各自只追加自己的增量。
          merged = { ...record, readingDurationMs: Math.max(record.readingDurationMs ?? 0, previousDuration + elapsedMs) };
        }
        store.put(merged);
      };
      return () => merged;
    });
  }

  function idbGetProgress(id: string) {
    return run(STORE_PROGRESS, 'readonly', store => store.get(id)).then(rec => (rec as ReadingProgress | undefined) || null);
  }

  function idbListProgress() {
    return run(STORE_PROGRESS, 'readonly', store => store.getAll()).then(list => (list as ReadingProgress[]) || []);
  }

  function setNativeDirtyMarker() {
    nativeWriteVersion++;
    nativeDirtyMemory = true;
    try {
      localStorage.setItem(NATIVE_DIRTY_KEY, '1');
    } catch (err) {}
  }

  function clearNativeDirtyMarker() {
    nativeDirtyMemory = false;
    try {
      localStorage.removeItem(NATIVE_DIRTY_KEY);
    } catch (err) {}
  }

  function hasNativeDirtyMarker() {
    if (nativeDirtyMemory) return true;
    try {
      return localStorage.getItem(NATIVE_DIRTY_KEY) === '1';
    } catch (err) {
      return false;
    }
  }

  function disableBrokenNativeMetadata(error: unknown) {
    console.warn('[HomuraStore] 原生元数据不可用，回退 IndexedDB', error);
    nativeMirrorFailed = true;
    disableNativeFeature('metadata', (error as { message?: string } | null | undefined)?.message || 'SQLite 元数据后端失败');
    nativeSnapshot = null;
  }

  async function trackNativeWrite<T>(task: () => Promise<T>) {
    if (!pendingMetadataWrites && hasNativeDirtyMarker()) nativeRebuildRequired = true;
    pendingMetadataWrites++;
    setNativeDirtyMarker();
    try {
      return await task();
    } finally {
      pendingMetadataWrites--;
      if (pendingMetadataWrites === 0 && !nativeMirrorFailed && !nativeRebuildRequired) clearNativeDirtyMarker();
    }
  }

  function queueNativeMirror(task: () => Promise<unknown>) {
    nativeWriteQueue = nativeWriteQueue.then(async () => {
      if (!canUseNativeMetadata()) return;
      try {
        await task();
      } catch (error) {
        disableBrokenNativeMetadata(error);
      }
    });
    return nativeWriteQueue;
  }

  async function rebuildNativeMetadata() {
    const snapshot = await readIndexedDbSnapshot();
    await replaceNativeMetadata(snapshot);
    nativeRebuildRequired = false;
    return { ...snapshot, books: snapshot.books.map(withoutCoverBlobs) };
  }

  async function writeAndMirror<T>(
    commit: () => Promise<{ value: T; revision: MetadataRevision }>,
    mirror: (value: T, revision: MetadataRevision) => Promise<boolean>,
    onCommit?: () => void
  ) {
    const apply = async () => {
      const { value, revision } = await commit();
      nativeSnapshot = null;
      const mirrored = queueNativeMirror(async () => {
        if (nativeRebuildRequired || !(await mirror(value, revision))) await rebuildNativeMetadata();
      });
      onCommit?.();
      await mirrored;
      return value;
    };
    return canUseNativeMetadata() ? trackNativeWrite(apply) : apply();
  }

  async function readMetadataRevision() {
    const record = await run(STORE_METADATA, 'readonly', store => store.get(REVISION_ID)) as { value?: string } | undefined;
    return record?.value ?? null;
  }

  async function loadNativeOrRebuild() {
    try {
      if (pendingMetadataWrites) return null;
      if (!hasNativeDirtyMarker()) {
        const loaded = nativeSnapshot ?? await loadNativeMetadata();
        const revision = await readMetadataRevision();
        if (loaded.revision && loaded.revision === revision && !hasNativeDirtyMarker()) {
          nativeSnapshot = loaded;
          return loaded;
        }
      }
      if (pendingMetadataWrites) return null;
      await trackNativeWrite(() => queueNativeMirror(async () => {
        nativeSnapshot = await rebuildNativeMetadata();
      }));
      return nativeSnapshot;
    } catch (error) {
      disableBrokenNativeMetadata(error);
      return null;
    }
  }

  async function getNativeSnapshot() {
    if (!canUseNativeMetadata()) return null;
    if (!nativeSnapshotPromise) {
      nativeSnapshotPromise = loadNativeOrRebuild().finally(() => {
        nativeSnapshotPromise = null;
      });
    }
    return nativeSnapshotPromise;
  }

  async function readMetadataList<K extends 'books' | 'collections' | 'progress'>(key: K, fallback: () => Promise<MetadataSnapshot[K]>) {
    const snapshot = await getNativeSnapshot();
    return snapshot ? snapshot[key] : fallback();
  }

  async function saveBookRecords(
    entries: SaveEntry[],
    options: { timing?: SaveTiming | null },
    mirror: (revision: MetadataRevision) => Promise<boolean>
  ) {
    const timing = options.timing;
    const idbStarted = timing ? nowMs() : 0;
    let sqliteStarted = 0;
    await writeAndMirror(
      () => idbSaveBooks(entries),
      (_, revision) => mirror(revision),
      () => {
        if (timing) {
          sqliteStarted = nowMs();
          timing.idbMs += sqliteStarted - idbStarted;
        }
        notifyMetadataChanges();
      }
    );
    if (timing) timing.sqliteMs += nowMs() - sqliteStarted;
  }

  function saveBook(meta: BookMetadata, source: BookSource, options: { timing?: SaveTiming | null } = {}) {
    return saveBookRecords([{ meta, source }], options, revision => upsertNativeBook(meta, revision));
  }

  async function saveBooks(entries: SaveEntry[], options: { timing?: SaveTiming | null } = {}) {
    if (!entries.length) return;
    await saveBookRecords(entries, options, revision => upsertNativeBooks(entries.map(entry => entry.meta), revision));
  }

  function listBooks() {
    return readMetadataList('books', async () => {
      const books = await idbListBooks();
      return canUseNativeBridge() ? books.map(withoutCoverBlobs) : books;
    });
  }

  async function readBookCovers(id: string): Promise<BookCovers | null> {
    try {
      if (disabled) throw new Error('IndexedDB 不可用');
      const meta = await idbGetBook(id);
      return meta ? bookCovers(meta) : null;
    } catch (error) {
      if (!canUseNativeMetadata() || nativeMirrorFailed || hasNativeDirtyMarker()) throw error;
      const version = nativeWriteVersion;
      const revision = await readMetadataRevision();
      if (!revision) throw error;
      const covers = await loadNativeBookCovers(id, revision);
      if (revision !== await readMetadataRevision() || version !== nativeWriteVersion || !canUseNativeMetadata() || hasNativeDirtyMarker()) throw error;
      return covers;
    }
  }

  async function updateBookCover(id: string, customCoverBlob: Blob | null | undefined) {
    const current = await idbGetBook(id);
    if (!current) throw new Error('书本尚未保存，请稍后重试');
    // WKWebView 覆写记录时可能释放旧封面的底层文件，提前复制要保留的原封面。
    const original = bookCovers(current).coverBlob;
    const coverBlob = original ? new Blob([await original.arrayBuffer()], { type: original.type }) : null;
    const covers = { coverBlob, customCoverBlob: customCoverBlob ?? null };
    await writeAndMirror(() => idbUpdateBook(id, covers), upsertNativeBook);
    return covers;
  }

  async function updateBookMeta(id: string, patch: Partial<BookMetadata>) {
    await writeAndMirror(() => idbUpdateBook(id, patch), upsertNativeBook);
  }

  function getSource(id: string) {
    return idbGetSource(id);
  }

  async function listNativeReferences() {
    if (disabled) return new Set<string>();
    const db = await openDb();
    return new Promise<Set<string>>((resolve, reject) => {
      const tx = db.transaction(STORE_SOURCES, 'readonly');
      const req = tx.objectStore(STORE_SOURCES).openCursor();
      const references = new Set<string>();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          for (const token of nativeReferencesOf(cursor.value)) references.add(token);
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve(references);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async function replaceBookSource(id: string, source: BookSource) {
    if (disabled) throw new Error('本地存储不可用');
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_BOOKS, STORE_SOURCES], 'readwrite');
      const req = tx.objectStore(STORE_BOOKS).getKey(id);
      let found = false;
      req.onsuccess = () => {
        found = req.result !== undefined;
        if (found) tx.objectStore(STORE_SOURCES).put({ ...source, id });
      };
      tx.oncomplete = () => found ? resolve() : reject(new Error('书目不存在'));
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    notifyMetadataChanges();
  }

  function updateSourceManifest(id: string, nativePageManifest: unknown) {
    return idbUpdateSourceManifest(id, nativePageManifest);
  }

  function updateSourcePdfOutline(id: string, pdfOutline: unknown) {
    return idbUpdateSourcePdfOutline(id, pdfOutline);
  }

  function updateSourceContentFingerprint(id: string, nativeReference: string, contentFingerprint: string) {
    return idbPatchSource(id, { contentFingerprint }, '内容指纹未保存', nativeReference);
  }

  async function updateBookFavorite(id: string, favorite: boolean) {
    await writeAndMirror(() => idbUpdateBook(id, { favorite: !!favorite }), upsertNativeBook, notifyMetadataChanges);
  }

  function listCollections() {
    return readMetadataList('collections', idbListCollections);
  }

  function saveCollections(collections: Collection[]) {
    return writeAndMirror(
      () => idbSaveCollections(collections),
      saveNativeCollections,
      notifyMetadataChanges
    );
  }

  function saveProgress(record: ReadingProgress, elapsedMs = 0) {
    if (disabled || typeof record.id !== 'string') return Promise.resolve(record);
    const id = record.id;
    return writeAndMirror(() => idbSaveProgress(id, record, elapsedMs), saveNativeProgress, notifyMetadataChanges);
  }

  async function getProgress(id: string) {
    const snapshot = await getNativeSnapshot();
    return snapshot ? snapshot.progress.find(record => record?.id === id) : idbGetProgress(id);
  }

  function listProgress() {
    return readMetadataList('progress', idbListProgress);
  }

  async function clearProgress() {
    if (disabled) return;
    await writeAndMirror(
      () => commitMetadata([STORE_PROGRESS], tx => {
        tx.objectStore(STORE_PROGRESS).clear();
        return () => undefined;
      }),
      (_, revision) => clearNativeProgress(revision),
      notifyMetadataChanges
    );
  }

  async function deleteProgress(id: string) {
    if (disabled) throw new Error('本地存储不可用，无法重置阅读进度');
    await writeAndMirror(
      () => commitMetadata([STORE_PROGRESS], tx => {
        tx.objectStore(STORE_PROGRESS).delete(id);
        return () => undefined;
      }),
      async () => false,
      notifyMetadataChanges
    );
  }

  async function deleteBook(id: string) {
    if (disabled) throw new Error('本地存储不可用，书本无法删除');
    // 书目、来源、进度和归属一起提交，提交后才回收原文件。
    await writeAndMirror(
      () => commitMetadata([STORE_BOOKS, STORE_SOURCES, STORE_PROGRESS, STORE_COLLECTIONS], tx => {
        tx.objectStore(STORE_BOOKS).delete(id);
        tx.objectStore(STORE_SOURCES).delete(id);
        tx.objectStore(STORE_PROGRESS).delete(id);
        const store = tx.objectStore(STORE_COLLECTIONS);
        const request = store.getAll();
        let updated: Collection[];
        request.onsuccess = () => {
          const current = (request.result as Collection[]).filter(item => Array.isArray(item.bookIds) && item.bookIds.includes(id));
          updated = moveCollectionBooks(current, [id], null);
          updated.forEach(item => store.put(item));
        };
        return () => updated;
      }),
      (updated, revision) => deleteNativeBook(id, updated, revision),
      notifyMetadataChanges
    );
    await Promise.allSettled([removeBookDir(id), removeNativeBookDir(id)]);
  }

  async function clear() {
    if (disabled) throw new Error('本地存储不可用，书架无法清空');
    const stores = [STORE_BOOKS, STORE_SOURCES, STORE_PROGRESS, STORE_COLLECTIONS];
    await writeAndMirror(
      () => commitMetadata(stores, tx => {
        for (const name of stores) tx.objectStore(name).clear();
        return () => undefined;
      }),
      (_, revision) => clearNativeMetadata(revision),
      notifyMetadataChanges
    );
    await Promise.allSettled([clearAll(), clearNativeSources()]);
  }

  async function readIndexedDbSnapshot(): Promise<MetadataSnapshot> {
    if (disabled) throw new Error('本地存储不可用，无法读取元数据');
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_BOOKS, STORE_PROGRESS, STORE_COLLECTIONS, STORE_METADATA], 'readonly');
      const books = tx.objectStore(STORE_BOOKS).getAll();
      const progress = tx.objectStore(STORE_PROGRESS).getAll();
      const collections = tx.objectStore(STORE_COLLECTIONS).getAll();
      const revision = tx.objectStore(STORE_METADATA).get(REVISION_ID);
      tx.oncomplete = () => resolve({
        books: books.result, progress: progress.result, collections: collections.result, revision: revision.result?.value ?? null
      });
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('本地存储不可用，无法读取元数据'));
    });
  }

  async function readSyncSnapshot(): Promise<SyncLocalSnapshot> {
    const { books, progress, collections } = await readIndexedDbSnapshot();
    return { books, progress, collections };
  }

  // 网络等待期间仍可阅读和编辑；提交前在事务内核对快照，变化时让同步引擎重试。
  async function applySyncMetadata(expected: SyncLocalSnapshot, next: SyncLocalSnapshot) {
    if (disabled) throw new Error('本地存储不可用，无法同步');
    await writeAndMirror(
      () => commitMetadata([STORE_BOOKS, STORE_PROGRESS, STORE_COLLECTIONS], (tx, abort) => {
        const books = tx.objectStore(STORE_BOOKS).getAll();
        const progress = tx.objectStore(STORE_PROGRESS).getAll();
        const collections = tx.objectStore(STORE_COLLECTIONS).getAll();
        let ready = 0;
        const apply = () => {
          if (++ready !== 3) return;
          const current = { books: books.result, progress: progress.result, collections: collections.result };
          if (localSnapshotSignature(current) !== localSnapshotSignature(expected)) {
            abort(new Error('SYNC_LOCAL_CHANGED'));
            return;
          }
          const favorites = new Map(next.books.map(book => [book.id, !!book.favorite]));
          for (const book of current.books as BookMetadata[]) {
            if (favorites.has(book.id)) tx.objectStore(STORE_BOOKS).put({ ...book, favorite: favorites.get(book.id) });
          }
          const oldProgress = new Map((current.progress as ReadingProgress[]).map(record => [String(record.id), record]));
          tx.objectStore(STORE_PROGRESS).clear();
          for (const record of next.progress) {
            // 远端只替换定位，保留每台设备自己的字体、方向与单双页设置。
            tx.objectStore(STORE_PROGRESS).put({ ...replacePortableProgress(oldProgress.get(String(record.id)), record), id: record.id });
          }
          tx.objectStore(STORE_COLLECTIONS).clear();
          for (const item of next.collections) tx.objectStore(STORE_COLLECTIONS).put(item);
        };
        books.onsuccess = progress.onsuccess = collections.onsuccess = apply;
        return () => undefined;
      }),
      async () => {
        await rebuildNativeMetadata();
        return true;
      }
    );
  }

  // 存储用量：usage/quota 来自浏览器估算，用于书架展示与配额预警
  async function estimateStorage() {
    try {
      if (!navigator.storage || !navigator.storage.estimate) return null;
      const { usage = 0, quota = 0 } = await navigator.storage.estimate();
      return { usage, quota, ratio: quota > 0 ? usage / quota : 0 };
    } catch (err) {
      return null;
    }
  }

  // 申请「持久存储」，避免浏览器清理缓存时把书架一起清掉
  async function requestPersistence() {
    try {
      if (!navigator.storage || typeof navigator.storage.persisted !== 'function') {
        return { supported: false, persisted: false };
      }
      let persisted = await navigator.storage.persisted();
      if (!persisted && typeof navigator.storage.persist === 'function') {
        persisted = await navigator.storage.persist();
      }
      return { supported: true, persisted: !!persisted };
    } catch (err) {
      console.warn('[HomuraStore] 无法申请持久存储', err);
      return { supported: true, persisted: false };
    }
  }

  return {
    saveBook,
    saveBooks,
    listBooks,
    readBookCovers,
    updateBookCover,
    updateBookMeta,
    updateBookFavorite,
    getSource,
    listNativeReferences,
    replaceBookSource,
    updateSourceManifest,
    updateSourcePdfOutline,
    updateSourceContentFingerprint,
    listCollections,
    saveCollections,
    saveProgress,
    getProgress,
    listProgress,
    clearProgress,
    deleteProgress,
    deleteBook,
    clear,
    estimateStorage,
    requestPersistence,
    readSyncSnapshot,
    applySyncMetadata,
    get disabled() {
      return disabled;
    }
  };
})();
