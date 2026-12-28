/* ============================================================================
   HOMURA · 远程书籍分块 LRU 缓存
   ----------------------------------------------------------------------------
   两级缓存（内存 L1 + IndexedDB L2），按 (bookId, version, start-end) 缓存
   WebDAV Range 读取结果：
   - 仅缓存已访问的字节区间，不主动下载整本书；
   - 超过容量上限（默认 256 MiB）自动按 LRU 淘汰最久未读分块；
   - 写入新版本时淘汰旧版本分块。
   ========================================================================== */

const DB_NAME = 'homura_remote_cache';
const DB_VERSION = 1;
const STORE_CHUNKS = 'chunks';
const INDEX_BOOK = 'by_book';
const INDEX_ACCESSED = 'by_last_accessed';

const DEFAULT_MEMORY_BUDGET = 24 * 1024 * 1024;
const BUDGET_STORAGE_KEY = 'homura_remote_cache_budget_mb';
const DEFAULT_PERSISTENT_BUDGET_MB = 256;
const MIN_PERSISTENT_BUDGET_MB = 64;
const MAX_PERSISTENT_BUDGET_MB = 4096;
const MAX_SINGLE_CHUNK = 8 * 1024 * 1024;
const TOUCH_INTERVAL_MS = 60_000;

interface CachedChunkRecord {
  key: string;
  bookId: string;
  version: string;
  size: number;
  lastAccessed: number;
  bytes: Uint8Array;
}

export interface RemoteRangeCacheStats {
  memoryBytes: number;
  memoryEntries: number;
}

export interface RemoteRangeCache {
  get(bookId: string, version: string, start: number, end: number): Promise<Uint8Array | null>;
  put(bookId: string, version: string, start: number, end: number, bytes: Uint8Array): Promise<void>;
  evictBook(bookId: string): Promise<void>;
  evictPrefix(prefix: string): Promise<void>;
  clear(): Promise<void>;
  getBudgetMb(): number;
  setBudgetMb(mb: number): number;
  estimatePersistentBytes(): Promise<number>;
  stats(): RemoteRangeCacheStats;
}

function clampBudgetMb(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_PERSISTENT_BUDGET_MB;
  return Math.min(MAX_PERSISTENT_BUDGET_MB, Math.max(MIN_PERSISTENT_BUDGET_MB, Math.round(num)));
}

function loadSavedBudgetMb(): number {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_PERSISTENT_BUDGET_MB;
    const raw = localStorage.getItem(BUDGET_STORAGE_KEY);
    if (!raw) return DEFAULT_PERSISTENT_BUDGET_MB;
    return clampBudgetMb(Number(raw));
  } catch {
    return DEFAULT_PERSISTENT_BUDGET_MB;
  }
}

function saveBudgetMb(mb: number) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(BUDGET_STORAGE_KEY, String(mb));
  } catch {
    // 忽略隐私模式或配额错误
  }
}

function makeKey(bookId: string, version: string, start: number, end: number) {
  return `${bookId}\0${version}\0${start}-${end}`;
}

function hasIndexedDb() {
  return typeof indexedDB !== 'undefined';
}

export function createRemoteRangeCache(options: {
  memoryBudget?: number;
  persistentBudget?: number;
  usePersistent?: boolean;
} = {}): RemoteRangeCache {
  const memoryBudget = options.memoryBudget ?? DEFAULT_MEMORY_BUDGET;
  const persistBudgetPref = options.persistentBudget === undefined;
  let budgetMb = options.persistentBudget !== undefined
    ? clampBudgetMb(options.persistentBudget / (1024 * 1024))
    : loadSavedBudgetMb();
  let persistentBudget = options.persistentBudget ?? budgetMb * 1024 * 1024;
  const usePersistent = options.usePersistent ?? true;

  // L1 内存 LRU（Map 迭代顺序即访问顺序，末尾为最新）
  const memory = new Map<string, { bookId: string; version: string; bytes: Uint8Array }>();
  let memoryBytes = 0;

  let dbPromise: Promise<IDBDatabase> | null = null;
  let dbDisabled = !usePersistent || !hasIndexedDb();
  let persistentBytes: number | null = null;
  let pruningPromise: Promise<void> | null = null;
  let evictionGeneration = 0;
  const seenVersions = new Map<string, string>();

  function setMemory(key: string, bookId: string, version: string, bytes: Uint8Array) {
    if (bytes.byteLength > memoryBudget) return;
    const existing = memory.get(key);
    if (existing) {
      memoryBytes -= existing.bytes.byteLength;
      memory.delete(key);
    }
    memory.set(key, { bookId, version, bytes });
    memoryBytes += bytes.byteLength;
    while (memoryBytes > memoryBudget && memory.size > 0) {
      const oldestKey = memory.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = memory.get(oldestKey);
      memory.delete(oldestKey);
      if (oldest) memoryBytes -= oldest.bytes.byteLength;
    }
  }

  function evictMemoryByBook(bookId: string, keepVersion?: string) {
    for (const [key, entry] of memory) {
      if (entry.bookId === bookId && (keepVersion === undefined || entry.version !== keepVersion)) {
        memoryBytes -= entry.bytes.byteLength;
        memory.delete(key);
      }
    }
  }

  function openDb(): Promise<IDBDatabase> {
    if (dbDisabled) return Promise.reject(new Error('IndexedDB 不可用'));
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
            const store = db.createObjectStore(STORE_CHUNKS, { keyPath: 'key' });
            store.createIndex(INDEX_BOOK, 'bookId', { unique: false });
            store.createIndex(INDEX_ACCESSED, 'lastAccessed', { unique: false });
          }
        };
        req.onsuccess = () => {
          req.result.onversionchange = () => {
            req.result.close();
            dbPromise = null;
          };
          resolve(req.result);
        };
        req.onerror = () => reject(req.error || new Error('远程缓存库打开失败'));
      } catch (err) {
        reject(err);
      }
    }).catch(err => {
      dbDisabled = true;
      dbPromise = null;
      throw err;
    });
    return dbPromise;
  }

  async function pruneOldVersions(bookId: string, activeVersion: string) {
    if (dbDisabled) return;
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        const index = tx.objectStore(STORE_CHUNKS).index(INDEX_BOOK);
        const req = index.openCursor(IDBKeyRange.only(bookId));
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          const record = cursor.value as CachedChunkRecord;
          if (record.version !== activeVersion) {
            if (persistentBytes !== null) persistentBytes = Math.max(0, persistentBytes - record.size);
            cursor.delete();
          }
          cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } catch {
      // 忽略后台清理失败
    }
  }

  function schedulePruneBudget() {
    if (dbDisabled || pruningPromise) return;
    if (persistentBytes !== null && persistentBytes <= persistentBudget) return;
    pruningPromise = (async () => {
      try {
        const db = await openDb();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_CHUNKS, 'readwrite');
          const store = tx.objectStore(STORE_CHUNKS);
          const index = store.index(INDEX_ACCESSED);
          const entries: Array<{ key: string; size: number }> = [];
          let total = 0;
          const req = index.openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
              const record = cursor.value as CachedChunkRecord;
              total += record.size;
              entries.push({ key: record.key, size: record.size });
              cursor.continue();
              return;
            }
            const target = Math.floor(persistentBudget * 0.85);
            if (total > persistentBudget) {
              for (const item of entries) {
                if (total <= target) break;
                store.delete(item.key);
                total -= item.size;
              }
            }
            persistentBytes = Math.max(0, total);
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } catch {
        // 忽略后台淘汰失败
      } finally {
        pruningPromise = null;
      }
    })();
  }

  async function get(bookId: string, version: string, start: number, end: number): Promise<Uint8Array | null> {
    const expected = end - start;
    if (!bookId || !version || expected <= 0 || expected > MAX_SINGLE_CHUNK) return null;
    const key = makeKey(bookId, version, start, end);
    const mem = memory.get(key);
    if (mem && mem.bytes.byteLength === expected) {
      // 刷新 L1 活跃顺序
      memory.delete(key);
      memory.set(key, mem);
      return mem.bytes.slice();
    }
    if (dbDisabled) return null;
    const generation = evictionGeneration;
    try {
      const db = await openDb();
      const record = await new Promise<CachedChunkRecord | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, 'readonly');
        const req = tx.objectStore(STORE_CHUNKS).get(key);
        req.onsuccess = () => resolve(req.result as CachedChunkRecord | undefined);
        req.onerror = () => reject(req.error);
      });
      if (generation !== evictionGeneration || !record || !(record.bytes instanceof Uint8Array) || record.bytes.byteLength !== expected) return null;
      setMemory(key, bookId, version, record.bytes);
      const now = Date.now();
      if (now - record.lastAccessed >= TOUCH_INTERVAL_MS) {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        const store = tx.objectStore(STORE_CHUNKS);
        const req = store.get(key);
        req.onsuccess = () => {
          const current = req.result as CachedChunkRecord | undefined;
          if (current && current.lastAccessed < now) store.put({ ...current, lastAccessed: now });
        };
      }
      return record.bytes.slice();
    } catch {
      return null;
    }
  }

  async function put(bookId: string, version: string, start: number, end: number, bytes: Uint8Array): Promise<void> {
    const length = end - start;
    if (!bookId || !version || length <= 0 || length > MAX_SINGLE_CHUNK || bytes.byteLength !== length) return;
    const copy = bytes.slice();
    const key = makeKey(bookId, version, start, end);
    const prevVersion = seenVersions.get(bookId);
    if (prevVersion !== version) {
      evictMemoryByBook(bookId, version);
      void pruneOldVersions(bookId, version);
    }
    seenVersions.set(bookId, version);
    setMemory(key, bookId, version, copy);
    if (dbDisabled) return;
    try {
      const db = await openDb();
      const record: CachedChunkRecord = {
        key,
        bookId,
        version,
        size: copy.byteLength,
        lastAccessed: Date.now(),
        bytes: copy
      };
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        const store = tx.objectStore(STORE_CHUNKS);
        const existingReq = store.get(key);
        existingReq.onsuccess = () => {
          const existing = existingReq.result as CachedChunkRecord | undefined;
          if (persistentBytes !== null) {
            persistentBytes += copy.byteLength - (existing?.size ?? 0);
          }
          store.put(record);
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      if (persistentBytes === null || persistentBytes > persistentBudget) {
        schedulePruneBudget();
      }
    } catch {
      // 缓存写入失败不影响正常阅读
    }
  }

  async function evictBook(bookId: string): Promise<void> {
    evictionGeneration++;
    evictMemoryByBook(bookId);
    seenVersions.delete(bookId);
    if (dbDisabled) return;
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        const index = tx.objectStore(STORE_CHUNKS).index(INDEX_BOOK);
        const req = index.openCursor(IDBKeyRange.only(bookId));
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          const record = cursor.value as CachedChunkRecord;
          if (persistentBytes !== null) persistentBytes = Math.max(0, persistentBytes - record.size);
          cursor.delete();
          cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } catch {
      // 忽略清理失败
    }
  }

  async function evictPrefix(prefix: string): Promise<void> {
    if (!prefix) return;
    evictionGeneration++;
    for (const [key, entry] of memory) {
      if (entry.bookId.startsWith(prefix)) {
        memoryBytes -= entry.bytes.byteLength;
        memory.delete(key);
      }
    }
    for (const bookId of Array.from(seenVersions.keys())) {
      if (bookId.startsWith(prefix)) seenVersions.delete(bookId);
    }
    if (dbDisabled) return;
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        const req = tx.objectStore(STORE_CHUNKS).openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          const record = cursor.value as CachedChunkRecord;
          if (record.bookId.startsWith(prefix)) {
            if (persistentBytes !== null) persistentBytes = Math.max(0, persistentBytes - record.size);
            cursor.delete();
          }
          cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } catch {
      // 忽略清理失败
    }
  }

  async function clear(): Promise<void> {
    evictionGeneration++;
    memory.clear();
    memoryBytes = 0;
    seenVersions.clear();
    if (dbDisabled) return;
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        tx.objectStore(STORE_CHUNKS).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      persistentBytes = 0;
    } catch (error) {
      persistentBytes = null;
      if (!dbDisabled) throw error;
    }
  }

  function getBudgetMb() {
    return budgetMb;
  }

  function setBudgetMb(mb: number) {
    const next = clampBudgetMb(mb);
    budgetMb = next;
    persistentBudget = next * 1024 * 1024;
    if (persistBudgetPref) saveBudgetMb(next);
    if (!dbDisabled) {
      persistentBytes = null;
      schedulePruneBudget();
    }
    return next;
  }

  async function estimatePersistentBytes(): Promise<number> {
    if (dbDisabled) return 0;
    await pruningPromise;
    if (persistentBytes !== null) return persistentBytes;
    try {
      const db = await openDb();
      const total = await new Promise<number>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, 'readonly');
        const req = tx.objectStore(STORE_CHUNKS).openCursor();
        let sum = 0;
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            sum += (cursor.value as CachedChunkRecord).size || 0;
            cursor.continue();
          } else {
            resolve(sum);
          }
        };
        req.onerror = () => reject(req.error);
      });
      persistentBytes = total;
      return total;
    } catch {
      return 0;
    }
  }

  function stats(): RemoteRangeCacheStats {
    return { memoryBytes, memoryEntries: memory.size };
  }

  return { get, put, evictBook, evictPrefix, clear, getBudgetMb, setBudgetMb, estimatePersistentBytes, stats };
}

export const remoteRangeCache = createRemoteRangeCache();
