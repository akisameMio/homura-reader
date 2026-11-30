/* ============================================================================
   HOMURA 书架本地存档
   ----------------------------------------------------------------------------
   IndexedDB 始终保存完整书目、原始文件来源、封面与进度，是数据存在性的最终
   依据；Tauri 环境额外把书目、书库、封面缩略图与进度镜像到 SQLite。

   books    : 书架元数据（标题 / 类型 / 页数 / 封面 Blob）
   sources  : 原始文件。桌面端优先存 FileSystemFileHandle（不占浏览器配额）；
              Android 存原生 AppData 相对路径，其余平台存 OPFS 或 IndexedDB Blob。
   progress : 每本书的阅读进度（页码索引 / 总页数 / 比例）

   原生写入前会落下 dirty 标记，成功后清除；若进程在两次写入之间退出，下次
   启动会从 IndexedDB 完整重建 SQLite，避免半截镜像把已删除的书复活。
   浏览器禁用 IndexedDB（例如直接 file:// 打开）时自动降级为纯内存模式。
   ========================================================================== */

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
  upsertNativeBooks
} from './nativeMetadata.ts';
import type { Book, BookSource, Collection, ReadingProgress } from '../types.ts';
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

function bookCovers(book: Book): BookCovers {
  return {
    coverBlob: book.coverBlob instanceof Blob && book.coverBlob.size > 0 ? book.coverBlob : null,
    customCoverBlob: book.customCoverBlob instanceof Blob && book.customCoverBlob.size > 0 ? book.customCoverBlob : null
  };
}

function withoutCoverBlobs(book: Book): Book {
  const { coverBlob, customCoverBlob, ...summary } = book;
  return {
    ...summary,
    hasCover: book.hasCover === true || (coverBlob instanceof Blob && coverBlob.size > 0),
    hasCustomCover: book.hasCustomCover === true || (customCoverBlob instanceof Blob && customCoverBlob.size > 0)
  };
}

export const HomuraStore = (() => {
  const DB_NAME = 'homura_shelf';
  const DB_VERSION = 3;
  const STORE_BOOKS = 'books';
  const STORE_SOURCES = 'sources';
  const STORE_PROGRESS = 'progress';
  const STORE_COLLECTIONS = 'collections';
  const NATIVE_DIRTY_KEY = 'homura-native-metadata-dirty';
  /** 逐本书维度写入的计时器（仅诊断用）；调用方可传任意数值字段 */
  interface SaveTiming {
    idbMs: number;
    sqliteMs: number;
    [key: string]: number;
  }
  /** SQLite 元数据的内存镜像快照 */
  interface MetadataSnapshot {
    books: Book[];
    collections: Collection[];
    progress: ReadingProgress[];
    initialized?: boolean;
  }
  /** saveBooks 的整批条目 */
  interface SaveEntry {
    meta: Book;
    source: BookSource;
  }
  let dbPromise: Promise<IDBDatabase> | null = null;
  let disabled = false;
  let nativeSnapshot: MetadataSnapshot | null = null;
  let nativeSnapshotPromise: Promise<MetadataSnapshot | null> | null = null;
  let nativeWriteQueue: Promise<unknown> = Promise.resolve();
  let pendingNativeWrites = 0;
  let nativeDirtyMemory = false;
  let nativeMirrorFailed = false;
  let nativeWriteVersion = 0;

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

  // 书籍元数据与源文件在同一次事务里写入，保证不会出现「有书没源」的孤儿记录
  function idbSaveBook(meta: Book, source: BookSource) {
    if (disabled) return Promise.reject(new Error('IndexedDB 不可用'));
    return openDb().then(db => new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_BOOKS, STORE_SOURCES], 'readwrite');
      tx.objectStore(STORE_BOOKS).put(meta);
      tx.objectStore(STORE_SOURCES).put(source);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  // 批量导入时把整批书目与来源放进同一次事务，避免每本一次提交。
  function idbSaveBooks(entries: SaveEntry[]) {
    if (disabled) return Promise.reject(new Error('IndexedDB 不可用'));
    return openDb().then(db => new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_BOOKS, STORE_SOURCES], 'readwrite');
      const books = tx.objectStore(STORE_BOOKS);
      const sources = tx.objectStore(STORE_SOURCES);
      for (const entry of entries) {
        books.put(entry.meta);
        sources.put(entry.source);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  function idbListBooks() {
    return run(STORE_BOOKS, 'readonly', (store) => store.getAll()).then((list) => (list as Book[]) || []);
  }

  function idbGetBook(id: string) {
    return run(STORE_BOOKS, 'readonly', (store) => store.get(id)).then((meta) => (meta as Book | undefined) || null);
  }

  function idbUpdateBookCover(id: string, covers: BookCovers) {
    if (disabled) return Promise.reject(new Error('本地存储不可用，封面未保存'));
    return openDb().then(db => new Promise<Book>((resolve, reject) => {
      const tx = db.transaction(STORE_BOOKS, 'readwrite');
      const store = tx.objectStore(STORE_BOOKS);
      let updated: Book | undefined;
      const req = store.get(id);
      req.onsuccess = () => {
        if (!req.result) return;
        updated = { ...req.result, ...covers };
        store.put(updated);
      };
      tx.oncomplete = () => updated ? resolve(updated) : reject(new Error('书本尚未保存，请稍后重试'));
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  // 只更新解析后可能变化的元数据，保留加入时间、收藏与自定义封面。
  function idbUpdateBookMeta(id: string, patch: Partial<Book>) {
    if (disabled) return Promise.reject(new Error('本地存储不可用，书本信息未保存'));
    return openDb().then(db => new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_BOOKS, 'readwrite');
      const store = tx.objectStore(STORE_BOOKS);
      let found = false;
      const req = store.get(id);
      req.onsuccess = () => {
        if (!req.result) return;
        found = true;
        store.put({ ...req.result, ...patch });
      };
      tx.oncomplete = () => found ? resolve() : reject(new Error('书本尚未保存，请稍后重试'));
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  function idbGetSource(id: string) {
    return run(STORE_SOURCES, 'readonly', (store) => store.get(id));
  }

  function idbUpdateSourceManifest(id: string, nativePageManifest: unknown) {
    if (disabled) return Promise.reject(new Error('本地存储不可用，书页清单未保存'));
    return openDb().then(db => new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SOURCES, 'readwrite');
      const store = tx.objectStore(STORE_SOURCES);
      let found = false;
      const req = store.get(id);
      req.onsuccess = () => {
        if (!req.result) return;
        found = true;
        store.put({ ...req.result, nativePageManifest });
      };
      tx.oncomplete = () => found ? resolve() : reject(new Error('书目来源不存在'));
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  function idbUpdateBookFavorite(id: string, favorite: boolean) {
    if (disabled) return Promise.reject(new Error('本地存储不可用，收藏未保存'));
    return openDb().then(db => new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_BOOKS, 'readwrite');
      const store = tx.objectStore(STORE_BOOKS);
      let found = false;
      const req = store.get(id);
      req.onsuccess = () => {
        if (!req.result) return;
        found = true;
        store.put({ ...req.result, favorite: !!favorite });
      };
      tx.oncomplete = () => found ? resolve() : reject(new Error('书本尚未保存，请稍后重试'));
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  function idbListCollections() {
    return run(STORE_COLLECTIONS, 'readonly', (store) => store.getAll()).then((list) => (list as Collection[]) || []);
  }

  // 整批写入归属，移动多个书本时不会留下同时属于两个书库的中间状态。
  function idbSaveCollections(collections: Collection[]) {
    if (disabled) return Promise.reject(new Error('IndexedDB 不可用，书库无法保存'));
    return openDb().then(db => new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_COLLECTIONS, 'readwrite');
      const store = tx.objectStore(STORE_COLLECTIONS);
      store.clear();
      collections.forEach((item) => store.put(item));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  }

  async function idbSaveProgress(record: ReadingProgress, elapsedMs: number): Promise<ReadingProgress> {
    const id = record.id;
    if (disabled || typeof id !== 'string') return record;
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PROGRESS, 'readwrite');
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
      tx.oncomplete = () => resolve(merged);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  function idbGetProgress(id: string) {
    return run(STORE_PROGRESS, 'readonly', (store) => store.get(id)).then((rec) => (rec as ReadingProgress | undefined) || null);
  }

  function idbListProgress() {
    return run(STORE_PROGRESS, 'readonly', (store) => store.getAll()).then((list) => (list as ReadingProgress[]) || []);
  }

  function idbClearProgress() {
    return run(STORE_PROGRESS, 'readwrite', (store) => store.clear());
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

  function markNativeDirty() {
    if (canUseNativeMetadata()) setNativeDirtyMarker();
  }

  function disableBrokenNativeMetadata(error: unknown) {
    console.warn('[HomuraStore] 原生元数据不可用，回退 IndexedDB', error);
    nativeMirrorFailed = true;
    disableNativeFeature('metadata', (error as { message?: string } | null | undefined)?.message || 'SQLite 元数据后端失败');
    nativeSnapshot = null;
  }

  // 原生镜像写入串行执行，等最后一项落盘后才清除 dirty 标记。
  // 任一项失败会保留标记，下次启动从 IndexedDB 重建 SQLite。
  function queueNativeMirror(task: () => Promise<unknown>) {
    if (!canUseNativeMetadata()) return Promise.resolve(false);
    pendingNativeWrites++;
    setNativeDirtyMarker();
    const runTask = nativeWriteQueue.then(task);
    nativeWriteQueue = runTask.catch(() => {});
    return runTask.then(
      () => {
        pendingNativeWrites--;
        if (pendingNativeWrites === 0 && !nativeMirrorFailed) clearNativeDirtyMarker();
        return true;
      },
      error => {
        pendingNativeWrites--;
        disableBrokenNativeMetadata(error);
        return false;
      }
    );
  }

  function upsertCachedBook(meta: Book) {
    if (!nativeSnapshot) return;
    const books = nativeSnapshot.books.filter((book) => book.id !== meta.id);
    books.push(withoutCoverBlobs(meta));
    books.sort((a, b) => (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0));
    nativeSnapshot = { ...nativeSnapshot, books };
  }

  function removeCachedBook(id: string) {
    if (!nativeSnapshot) return;
    nativeSnapshot = {
      ...nativeSnapshot,
      books: nativeSnapshot.books.filter((book) => book.id !== id),
      progress: nativeSnapshot.progress.filter((record) => record.id !== id)
    };
  }

  function replaceCachedCollections(collections: Collection[]) {
    if (nativeSnapshot) nativeSnapshot = { ...nativeSnapshot, collections };
  }

  function upsertCachedProgress(record: ReadingProgress) {
    if (!nativeSnapshot) return;
    nativeSnapshot = {
      ...nativeSnapshot,
      progress: nativeSnapshot.progress.filter((item) => item.id !== record.id).concat(record)
    };
  }

  function clearCachedProgress() {
    if (nativeSnapshot) nativeSnapshot = { ...nativeSnapshot, progress: [] };
  }

  async function readIndexedDbSnapshot(): Promise<MetadataSnapshot> {
    return {
      books: await idbListBooks(),
      collections: await idbListCollections(),
      progress: await idbListProgress()
    };
  }

  async function loadNativeOrMigrate() {
    try {
      const loaded = (await loadNativeMetadata()) as unknown as MetadataSnapshot;
      if (loaded.initialized) {
        nativeSnapshot = loaded;
        return nativeSnapshot;
      }
    } catch (err) {
      disableBrokenNativeMetadata(err);
      return null;
    }

    // 首次启用 SQLite，或上次镜像中途失败：IndexedDB 是唯一完整快照。
    const fallback = await readIndexedDbSnapshot();
    nativeSnapshot = { ...fallback, books: fallback.books.map(withoutCoverBlobs) };
    await queueNativeMirror(() => replaceNativeMetadata(fallback));
    return nativeSnapshot;
  }

  async function getNativeSnapshot() {
    if (!canUseNativeMetadata()) return null;
    if (nativeSnapshot) return nativeSnapshot;
    if (!nativeSnapshotPromise) {
      nativeSnapshotPromise = (hasNativeDirtyMarker()
        ? (async () => {
          const fallback = await readIndexedDbSnapshot();
          nativeSnapshot = { ...fallback, books: fallback.books.map(withoutCoverBlobs) };
          await queueNativeMirror(() => replaceNativeMetadata(fallback));
          return nativeSnapshot;
        })()
        : loadNativeOrMigrate()
      ).finally(() => {
        nativeSnapshotPromise = null;
      });
    }
    return nativeSnapshotPromise;
  }

  async function readMetadataList<K extends 'books' | 'collections' | 'progress'>(key: K, fallback: () => Promise<MetadataSnapshot[K]>) {
    const snapshot = await getNativeSnapshot();
    return snapshot ? snapshot[key] || ([] as MetadataSnapshot[K]) : fallback();
  }

  async function mirrorBook(meta: Book) {
    if (!canUseNativeMetadata()) return;
    const written = await queueNativeMirror(() => upsertNativeBook(meta));
    if (written) upsertCachedBook(meta);
  }

  async function mirrorBooks(metas: Book[]) {
    if (!canUseNativeMetadata() || metas.length === 0) return;
    const written = await queueNativeMirror(() => upsertNativeBooks(metas));
    if (written) metas.forEach(upsertCachedBook);
  }

  async function saveBook(meta: Book, source: BookSource, options: { timing?: SaveTiming | null } = {}) {
    const timing = options.timing || null;
    markNativeDirty();
    const idbStarted = timing ? nowMs() : 0;
    await idbSaveBook(meta, source);
    notifyMetadataChanges();
    if (timing) timing.idbMs += nowMs() - idbStarted;
    upsertCachedBook(meta);
    const sqliteStarted = timing ? nowMs() : 0;
    await mirrorBook(meta);
    if (timing) timing.sqliteMs += nowMs() - sqliteStarted;
  }

  async function saveBooks(entries: SaveEntry[], options: { timing?: SaveTiming | null } = {}) {
    if (!entries.length) return;
    const timing = options.timing || null;
    markNativeDirty();
    const idbStarted = timing ? nowMs() : 0;
    await idbSaveBooks(entries);
    notifyMetadataChanges();
    if (timing) timing.idbMs += nowMs() - idbStarted;
    entries.forEach(entry => upsertCachedBook(entry.meta));
    const sqliteStarted = timing ? nowMs() : 0;
    await mirrorBooks(entries.map(entry => entry.meta));
    if (timing) timing.sqliteMs += nowMs() - sqliteStarted;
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
      const covers = await loadNativeBookCovers(id);
      if (version !== nativeWriteVersion || !canUseNativeMetadata() || hasNativeDirtyMarker()) throw error;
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
    markNativeDirty();
    const meta = await idbUpdateBookCover(id, covers);
    upsertCachedBook(meta);
    await mirrorBook(meta);
    return covers;
  }

  async function updateBookMeta(id: string, patch: Partial<Book>) {
    markNativeDirty();
    await idbUpdateBookMeta(id, patch);
    const meta = await idbGetBook(id);
    if (meta) {
      upsertCachedBook(meta);
      await mirrorBook(meta);
    }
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

  async function updateBookFavorite(id: string, favorite: boolean) {
    markNativeDirty();
    await idbUpdateBookFavorite(id, favorite);
    notifyMetadataChanges();
    const meta = await idbGetBook(id);
    if (meta) {
      upsertCachedBook(meta);
      await mirrorBook(meta);
    }
  }

  function listCollections() {
    return readMetadataList('collections', idbListCollections);
  }

  async function saveCollections(collections: Collection[]) {
    markNativeDirty();
    await idbSaveCollections(collections);
    notifyMetadataChanges();
    replaceCachedCollections(collections);
    if (!canUseNativeMetadata()) return;
    const written = await queueNativeMirror(() => saveNativeCollections(collections));
    if (written) replaceCachedCollections(collections);
  }

  // ---- 阅读进度：按书籍 id 记录当前位置，翻页时高频写入 ----
  async function saveProgress(record: ReadingProgress, elapsedMs = 0) {
    markNativeDirty();
    const saved = await idbSaveProgress(record, elapsedMs);
    notifyMetadataChanges();
    upsertCachedProgress(saved);
    if (canUseNativeMetadata()) await queueNativeMirror(() => saveNativeProgress(saved));
    return saved;
  }

  async function getProgress(id: string) {
    const snapshot = await getNativeSnapshot();
    if (snapshot) return snapshot.progress.find((record) => record?.id === id);
    return idbGetProgress(id);
  }

  function listProgress() {
    return readMetadataList('progress', idbListProgress);
  }

  async function clearProgress() {
    markNativeDirty();
    await idbClearProgress();
    notifyMetadataChanges();
    clearCachedProgress();
    if (!canUseNativeMetadata()) return;
    const written = await queueNativeMirror(clearNativeProgress);
    if (written) clearCachedProgress();
  }

  async function deleteBook(id: string) {
    markNativeDirty();
    // 先提交元数据删除，再回收原始文件；事务失败时不能留下「记录还在、源文件已删」的坏书。
    if (!disabled) {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_BOOKS, STORE_SOURCES, STORE_PROGRESS], 'readwrite');
        tx.objectStore(STORE_BOOKS).delete(id);
        tx.objectStore(STORE_SOURCES).delete(id);
        tx.objectStore(STORE_PROGRESS).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }
    removeCachedBook(id);
    notifyMetadataChanges();
    if (canUseNativeMetadata()) {
      const written = await queueNativeMirror(() => deleteNativeBook(id));
      if (written) removeCachedBook(id);
    }
    await Promise.allSettled([removeBookDir(id), removeNativeBookDir(id)]);
  }

  async function clear() {
    markNativeDirty();
    // 清空也必须先完成元数据事务，再由调用方在互斥队列内回收源文件。
    if (!disabled) {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_BOOKS, STORE_SOURCES, STORE_PROGRESS, STORE_COLLECTIONS], 'readwrite');
        tx.objectStore(STORE_BOOKS).clear();
        tx.objectStore(STORE_SOURCES).clear();
        tx.objectStore(STORE_PROGRESS).clear();
        tx.objectStore(STORE_COLLECTIONS).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }
    nativeSnapshot = null;
    notifyMetadataChanges();
    if (canUseNativeMetadata()) {
      const written = await queueNativeMirror(clearNativeMetadata);
      if (written) nativeSnapshot = null;
    }
    await Promise.allSettled([clearAll(), clearNativeSources()]);
  }

  // 同步快照始终读 IndexedDB，并在单个只读事务中取得一致版本。
  async function readSyncSnapshot(): Promise<SyncLocalSnapshot> {
    if (disabled) throw new Error('本地存储不可用，无法同步');
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_BOOKS, STORE_PROGRESS, STORE_COLLECTIONS], 'readonly');
      const books = tx.objectStore(STORE_BOOKS).getAll();
      const progress = tx.objectStore(STORE_PROGRESS).getAll();
      const collections = tx.objectStore(STORE_COLLECTIONS).getAll();
      tx.oncomplete = () => resolve({ books: books.result, progress: progress.result, collections: collections.result });
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('本地存储不可用，无法同步'));
    });
  }

  // 网络等待期间仍可阅读和编辑；提交前在事务内核对快照，变化时让同步引擎重试。
  async function applySyncMetadata(expected: SyncLocalSnapshot, next: SyncLocalSnapshot) {
    if (disabled) throw new Error('本地存储不可用，无法同步');
    const db = await openDb();
    markNativeDirty();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_BOOKS, STORE_PROGRESS, STORE_COLLECTIONS], 'readwrite');
      const books = tx.objectStore(STORE_BOOKS).getAll();
      const progress = tx.objectStore(STORE_PROGRESS).getAll();
      const collections = tx.objectStore(STORE_COLLECTIONS).getAll();
      let conflict = false;
      let ready = 0;
      const apply = () => {
        if (++ready !== 3) return;
        const current = { books: books.result, progress: progress.result, collections: collections.result };
        if (localSnapshotSignature(current) !== localSnapshotSignature(expected)) {
          conflict = true;
          tx.abort();
          return;
        }
        const favorites = new Map(next.books.map(book => [book.id, !!book.favorite]));
        for (const book of current.books as Book[]) {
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
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(conflict ? new Error('SYNC_LOCAL_CHANGED') : tx.error || new Error('同步数据保存失败'));
    });
    nativeSnapshot = null;
    if (canUseNativeMetadata()) {
      await queueNativeMirror(async () => replaceNativeMetadata(await readSyncSnapshot()));
    }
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
    listCollections,
    saveCollections,
    saveProgress,
    getProgress,
    listProgress,
    clearProgress,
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
