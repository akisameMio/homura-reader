/* ============================================================================
   HOMURA · TTS 双层持久化音频缓存（深模块 + Ports & Adapters）
   ----------------------------------------------------------------------------
   - 收口全部缓存不变量于单个 TtsAudioCache 接口后：
     1. 读取（get / hasKeys / listBookEntries / getStats）不受 enabled 开关门控；
     2. 写入区分 persistence: 'auto'（受开关门控、缺字段或 I/O 异常静默跳过）
        与 'pinned'（穿透开关、强制落盘并保护书籍、参数缺失或 I/O 失败抛错）；
     3. 降限与取消保护自动触发非 pinned LRU 淘汰，保留本次写入的 keepKey；
     4. 全部突变操作经内部 FIFO 串行队列排布，前次失败不毒化后续任务。
   - 三个真实接缝（Seam）：
     1. backend：Tauri 原生命令（桌面 + Android）| Web IndexedDB | 内存单测；
     2. configStore：localStorage | 内存单测；
     3. fileDelivery：浏览器下载（Web 回退导出）| 内存记录（单测）。
   - 严禁导入 vue / pinia / @tauri-apps/api。
   ========================================================================== */

import { base64ToBytes, canUseNativeBridge } from './nativeRuntime.ts';
import { buildExportChapterFileName, stitchChapterAudioBytes } from './ttsAudioStitcher.ts';

export const TTS_DISK_CACHE_ENABLED_KEY = 'homura_tts_disk_cache_enabled';
export const TTS_TEMP_CACHE_LIMIT_KEY = 'homura_tts_temp_cache_limit_mb';
export const TTS_TEMP_CACHE_LIMIT_OPTIONS = [200, 500, 1024, 2048] as const;
export type TtsTempCacheLimitMb = typeof TTS_TEMP_CACHE_LIMIT_OPTIONS[number];

const DEFAULT_TEMP_CACHE_LIMIT_MB: TtsTempCacheLimitMb = 500;
const ACCESS_TOUCH_INTERVAL_MS = 60_000;
const NATIVE_EVICT_PROBE_BOOK_ID = '__homura_evict_probe__';

export interface TtsAudioCacheConfig {
  readonly enabled: boolean;
  readonly tempLimitMb: TtsTempCacheLimitMb;
}

export type TtsAudioLookup = string | { cacheKey?: string; keyHash?: string };

export interface TtsCacheBookStat {
  bookId: string;
  bookTitle: string;
  pinned: boolean;
  sizeBytes: number;
  entryCount: number;
  chapters: number[];
}

export interface TtsDiskCacheStats {
  totalBytes: number;
  tempBytes: number;
  pinnedBytes: number;
  totalEntries: number;
  tempEntries: number;
  pinnedEntries: number;
  books: TtsCacheBookStat[];
}

export interface TtsCachedAudioResult {
  blob: Blob;
  contentType: string;
  sizeBytes: number;
}

export interface TtsCachePutInput {
  cacheKey?: string;
  bookId?: string;
  bookTitle?: string;
  chapterIndex?: number;
  chunkId?: string;
  blob: Blob;
  contentType?: string;
  /**
   * 'auto'（默认，听书/预取热路径）：受 enabled 门控；空字段/开关关闭/I/O 失败均静默跳过。
   * 'pinned'（有声书构建）：绕过 enabled 强制落盘并自动保护该书；参数缺失或 I/O 失败抛错。
   */
  persistence?: 'auto' | 'pinned';
  textHash?: string;
  builtRate?: number;
  providerType?: string;
  providerId?: string;
}

export interface TtsCachePutResult {
  persisted: boolean;
  stats: TtsDiskCacheStats | null;
}

export interface TtsTempLimitUpdateResult {
  tempLimitMb: TtsTempCacheLimitMb;
  stats: TtsDiskCacheStats;
}

export type TtsCacheClearTarget =
  | { mode: 'temp' }
  | { mode: 'all' }
  | { mode: 'book'; bookId: string };

export interface TtsCacheBookEntryInfo {
  keyHash: string;
  cacheKey?: string | null;
  chapterIndex: number;
  chunkId: string;
  textHash?: string | null;
  builtRate?: number | null;
  providerType?: string | null;
  providerId?: string | null;
  contentType: string;
  sizeBytes: number;
  createdAt: number;
  pinned: boolean;
}

export interface TtsCacheExportChapterParams {
  bookTitle: string;
  chapterTitle: string;
  chapterIndex: number;
  items: Array<{ cacheKey: string; keyHash?: string; pauseBefore: boolean }>;
}

export interface TtsCacheExportResult {
  fileName: string;
  sizeBytes: number;
  ext: string;
}

export interface TtsCacheBatchExportResult {
  exportedCount: number;
  totalBytes: number;
}

export interface NormalizedPutParams {
  cacheKey: string;
  bookId: string;
  bookTitle: string;
  chapterIndex: number;
  chunkId: string;
  blob: Blob;
  contentType: string;
  pinned: boolean;
  textHash?: string;
  builtRate?: number;
  providerType?: string;
  providerId?: string;
}

/** Seam 1：音频持久化后端（Tauri 原生 | Web IndexedDB | 内存测试）。 */
export interface TtsAudioCacheBackend {
  getByKey(cacheKey: string): Promise<TtsCachedAudioResult | null>;
  getByHash(keyHash: string): Promise<TtsCachedAudioResult | null>;
  listBookEntries(bookId: string): Promise<TtsCacheBookEntryInfo[]>;
  put(params: NormalizedPutParams, maxTempBytes: number): Promise<TtsDiskCacheStats>;
  hasKeys(cacheKeys: readonly string[]): Promise<Set<string>>;
  getStats(): Promise<TtsDiskCacheStats>;
  setBookPinned(bookId: string, bookTitle: string, pinned: boolean, maxTempBytes: number): Promise<TtsDiskCacheStats>;
  evictUnpinned(maxTempBytes: number): Promise<TtsDiskCacheStats>;
  clear(target: TtsCacheClearTarget): Promise<TtsDiskCacheStats>;
  // 原生端直出：避免整章大体积音频 Base64 往返 WebView 内存
  exportChapter?(params: TtsCacheExportChapterParams): Promise<TtsCacheExportResult | null>;
  exportChapters?(params: {
    bookTitle: string;
    chapters: TtsCacheExportChapterParams[];
  }): Promise<TtsCacheBatchExportResult | null>;
}

/** Seam 2：配置持久化（localStorage | 内存测试）。 */
export interface TtsCacheConfigStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Seam 3：Web 回退导出文件交付（浏览器下载 | 内存记录）。 */
export interface TtsAudioFileDelivery {
  deliver(fileName: string, bytes: Uint8Array, mimeType: string): void | Promise<void>;
}

export interface TtsAudioCacheDependencies {
  backend?: TtsAudioCacheBackend | (() => TtsAudioCacheBackend);
  configStore?: TtsCacheConfigStore | null;
  fileDelivery?: TtsAudioFileDelivery;
  now?: () => number;
}

export interface TtsAudioCache {
  readonly limitOptions: readonly TtsTempCacheLimitMb[];
  get(lookup: TtsAudioLookup): Promise<TtsCachedAudioResult | null>;
  put(input: TtsCachePutInput): Promise<TtsCachePutResult>;
  hasKeys(cacheKeys: readonly string[]): Promise<Set<string>>;
  listBookEntries(bookId: string): Promise<TtsCacheBookEntryInfo[]>;
  getStats(): Promise<TtsDiskCacheStats>;
  getConfig(): TtsAudioCacheConfig;
  setEnabled(enabled: boolean): TtsAudioCacheConfig;
  setTempLimitMb(mb: number): Promise<TtsTempLimitUpdateResult>;
  pinBook(bookId: string, bookTitle: string, pinned?: boolean): Promise<TtsDiskCacheStats>;
  clear(target: TtsCacheClearTarget): Promise<TtsDiskCacheStats>;
  exportChapter(params: TtsCacheExportChapterParams): Promise<TtsCacheExportResult | null>;
  exportChapters(params: {
    bookTitle: string;
    chapters: TtsCacheExportChapterParams[];
  }): Promise<TtsCacheBatchExportResult | null>;
}

export function createEmptyTtsCacheStats(): TtsDiskCacheStats {
  return {
    totalBytes: 0,
    tempBytes: 0,
    pinnedBytes: 0,
    totalEntries: 0,
    tempEntries: 0,
    pinnedEntries: 0,
    books: []
  };
}

/* ----------------------------------------------------------------------------
   进程内纯逻辑（配置归一化、统计聚合、LRU 淘汰规划）
   -------------------------------------------------------------------------- */

function normalizeTempLimitMb(mb: number): TtsTempCacheLimitMb {
  const parsed = typeof mb === 'number' && Number.isFinite(mb) ? Math.trunc(mb) : DEFAULT_TEMP_CACHE_LIMIT_MB;
  return TTS_TEMP_CACHE_LIMIT_OPTIONS.includes(parsed as TtsTempCacheLimitMb)
    ? (parsed as TtsTempCacheLimitMb)
    : DEFAULT_TEMP_CACHE_LIMIT_MB;
}

function parseEnabledFlag(raw: string | null): boolean {
  if (raw === '0' || raw === 'false') return false;
  return true;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x4000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

interface StoredCacheEntry {
  cacheKey: string;
  bookId: string;
  bookTitle: string;
  chapterIndex: number;
  chunkId: string;
  contentType: string;
  sizeBytes: number;
  createdAt: number;
  lastAccessAt: number;
  blob: Blob;
  textHash?: string;
  builtRate?: number;
  providerType?: string;
  providerId?: string;
}

interface StoredPinnedMeta {
  bookId: string;
  bookTitle: string;
  pinnedAt: number;
}

function computeCacheStats(
  entries: readonly StoredCacheEntry[],
  pinnedList: readonly StoredPinnedMeta[]
): TtsDiskCacheStats {
  const pinnedMap = new Map(pinnedList.map(p => [p.bookId, p]));
  let totalBytes = 0;
  let tempBytes = 0;
  let pinnedBytes = 0;
  let tempEntries = 0;
  let pinnedEntries = 0;
  const byBook = new Map<string, { title: string; pinned: boolean; sizeBytes: number; entryCount: number; chapters: Set<number> }>();

  for (const e of entries) {
    const isPinned = pinnedMap.has(e.bookId);
    totalBytes += e.sizeBytes;
    if (isPinned) {
      pinnedBytes += e.sizeBytes;
      pinnedEntries++;
    } else {
      tempBytes += e.sizeBytes;
      tempEntries++;
    }
    let rec = byBook.get(e.bookId);
    if (!rec) {
      rec = {
        title: pinnedMap.get(e.bookId)?.bookTitle || e.bookTitle || '',
        pinned: isPinned,
        sizeBytes: 0,
        entryCount: 0,
        chapters: new Set<number>()
      };
      byBook.set(e.bookId, rec);
    }
    rec.sizeBytes += e.sizeBytes;
    rec.entryCount++;
    rec.chapters.add(e.chapterIndex);
  }

  const books: TtsCacheBookStat[] = Array.from(byBook.entries()).map(([bookId, r]) => ({
    bookId,
    bookTitle: r.title,
    pinned: r.pinned,
    sizeBytes: r.sizeBytes,
    entryCount: r.entryCount,
    chapters: Array.from(r.chapters).sort((a, b) => a - b)
  }));
  books.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (b.sizeBytes - a.sizeBytes));

  return {
    totalBytes,
    tempBytes,
    pinnedBytes,
    totalEntries: entries.length,
    tempEntries,
    pinnedEntries,
    books
  };
}

function planUnpinnedEviction(
  entries: readonly StoredCacheEntry[],
  pinnedIds: ReadonlySet<string>,
  maxTempBytes: number,
  keepKey?: string
): string[] {
  let unpinnedBytes = 0;
  const candidates: StoredCacheEntry[] = [];
  for (const e of entries) {
    if (pinnedIds.has(e.bookId)) continue;
    unpinnedBytes += e.sizeBytes;
    if (e.cacheKey !== keepKey) candidates.push(e);
  }
  if (unpinnedBytes <= maxTempBytes) return [];
  candidates.sort((a, b) => a.lastAccessAt - b.lastAccessAt);
  const toDelete: string[] = [];
  for (const c of candidates) {
    if (unpinnedBytes <= maxTempBytes) break;
    toDelete.push(c.cacheKey);
    unpinnedBytes -= c.sizeBytes;
  }
  return toDelete;
}

function formatBookEntries(
  entries: readonly StoredCacheEntry[],
  bookId: string,
  isPinned: boolean
): TtsCacheBookEntryInfo[] {
  return entries
    .filter(e => e.bookId === bookId && Boolean(e.blob))
    .map(e => ({
      keyHash: e.cacheKey,
      cacheKey: e.cacheKey,
      chapterIndex: e.chapterIndex,
      chunkId: e.chunkId,
      textHash: e.textHash ?? null,
      builtRate: typeof e.builtRate === 'number' ? e.builtRate : null,
      providerType: e.providerType ?? null,
      providerId: e.providerId ?? null,
      contentType: e.contentType || e.blob.type || 'audio/mpeg',
      sizeBytes: e.sizeBytes || e.blob.size,
      createdAt: e.createdAt,
      pinned: isPinned
    }))
    .sort((a, b) => (a.chapterIndex - b.chapterIndex) || (b.createdAt - a.createdAt));
}

/* ----------------------------------------------------------------------------
   Adapter 1a：Tauri 原生命令后端（桌面 + Android）
   -------------------------------------------------------------------------- */

export type TauriInvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

function getWindowNativeInvoke(): TauriInvokeFn | null {
  if (typeof window === 'undefined' || !canUseNativeBridge()) return null;
  const core = window.__TAURI__?.core;
  return core && typeof core.invoke === 'function' ? core.invoke.bind(core) : null;
}

function decodeNativePayload(payload: unknown): TtsCachedAudioResult | null {
  const data = payload as { audioBase64?: string; contentType?: string; sizeBytes?: number } | null;
  if (!data?.audioBase64) return null;
  const bytes = base64ToBytes(data.audioBase64);
  if (bytes.byteLength <= 0) return null;
  const mime = data.contentType || 'audio/mpeg';
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return {
    blob: new Blob([ab], { type: mime }),
    contentType: mime,
    sizeBytes: bytes.byteLength
  };
}

export function createNativeTtsCacheBackend(customInvoke?: TauriInvokeFn): TtsAudioCacheBackend {
  const resolveInvoke = (): TauriInvokeFn => {
    const fn = customInvoke ?? getWindowNativeInvoke();
    if (!fn) throw new Error('原生音频缓存桥接不可用');
    return fn;
  };

  async function getStats(): Promise<TtsDiskCacheStats> {
    try {
      return await resolveInvoke()('tts_cache_stats') as TtsDiskCacheStats;
    } catch {
      return createEmptyTtsCacheStats();
    }
  }

  return {
    async getByKey(cacheKey) {
      if (!cacheKey) return null;
      try {
        return decodeNativePayload(await resolveInvoke()('tts_cache_get', { cacheKey }));
      } catch {
        return null;
      }
    },

    async getByHash(keyHash) {
      if (!keyHash) return null;
      try {
        return decodeNativePayload(await resolveInvoke()('tts_cache_get_by_hash', { keyHash }));
      } catch {
        return null;
      }
    },

    async listBookEntries(bookId) {
      if (!bookId) return [];
      try {
        const list = await resolveInvoke()('tts_cache_list_book_entries', { bookId }) as TtsCacheBookEntryInfo[] | null;
        return Array.isArray(list) ? list : [];
      } catch {
        return [];
      }
    },

    async put(params, maxTempBytes) {
      const bytes = new Uint8Array(await params.blob.arrayBuffer());
      return await resolveInvoke()('tts_cache_put', {
        args: {
          cacheKey: params.cacheKey,
          bookId: params.bookId,
          bookTitle: params.bookTitle,
          chapterIndex: params.chapterIndex,
          chunkId: params.chunkId,
          audioBase64: bytesToBase64(bytes),
          contentType: params.contentType,
          pinned: params.pinned ? true : null,
          maxTempBytes,
          textHash: params.textHash ?? null,
          builtRate: typeof params.builtRate === 'number' ? params.builtRate : null,
          providerType: params.providerType ?? null,
          providerId: params.providerId ?? null
        }
      }) as TtsDiskCacheStats;
    },

    async hasKeys(cacheKeys) {
      const unique = Array.from(new Set(cacheKeys.filter(Boolean)));
      if (!unique.length) return new Set();
      try {
        const found = await resolveInvoke()('tts_cache_has_batch', { cacheKeys: unique }) as string[];
        return new Set(found || []);
      } catch {
        return new Set();
      }
    },

    getStats,

    async setBookPinned(bookId, bookTitle, pinned, maxTempBytes) {
      return await resolveInvoke()('tts_cache_set_book_pinned', {
        bookId,
        bookTitle,
        pinned,
        maxTempBytes
      }) as TtsDiskCacheStats;
    },

    async evictUnpinned(maxTempBytes) {
      const current = await getStats();
      if (current.tempBytes <= maxTempBytes) return current;
      // 现有 Rust 协议无独立 trim 命令，以永不冲突的哨兵标识调用 unpin 触发 evict_unpinned_to_limit，不触碰真实书籍 pin 状态。
      return await resolveInvoke()('tts_cache_set_book_pinned', {
        bookId: NATIVE_EVICT_PROBE_BOOK_ID,
        bookTitle: '',
        pinned: false,
        maxTempBytes
      }) as TtsDiskCacheStats;
    },

    async clear(target) {
      return await resolveInvoke()('tts_cache_clear', {
        mode: target.mode,
        bookId: target.mode === 'book' ? target.bookId : null
      }) as TtsDiskCacheStats;
    },

    async exportChapter(params) {
      return await resolveInvoke()('tts_cache_export_chapter', { args: params }) as TtsCacheExportResult | null;
    },

    async exportChapters(params) {
      return await resolveInvoke()('tts_cache_export_chapters_dir', { args: params }) as TtsCacheBatchExportResult | null;
    }
  };
}

/* ----------------------------------------------------------------------------
   Adapter 1b：纯 Web 回退后端（独立 IndexedDB：homura_tts_audio_cache）
   -------------------------------------------------------------------------- */

const IDB_NAME = 'homura_tts_audio_cache';
const IDB_VERSION = 1;
const STORE_ENTRIES = 'entries';
const STORE_PINNED = 'pinned_books';

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function waitTx(tx: IDBTransaction): Promise<void> {
  return new Promise(resolve => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

export function createIndexedDbTtsCacheBackend(options: { now?: () => number } = {}): TtsAudioCacheBackend {
  const now = options.now ?? Date.now;
  let idbPromise: Promise<IDBDatabase | null> | null = null;

  function openCacheDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (idbPromise) return idbPromise;
    idbPromise = new Promise(resolve => {
      try {
        const req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
            db.createObjectStore(STORE_ENTRIES, { keyPath: 'cacheKey' });
          }
          if (!db.objectStoreNames.contains(STORE_PINNED)) {
            db.createObjectStore(STORE_PINNED, { keyPath: 'bookId' });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onclose = () => { idbPromise = null; };
          resolve(db);
        };
        req.onerror = () => {
          idbPromise = null;
          resolve(null);
        };
      } catch {
        idbPromise = null;
        resolve(null);
      }
    });
    return idbPromise;
  }

  async function readAll(): Promise<{ db: IDBDatabase | null; entries: StoredCacheEntry[]; pinned: StoredPinnedMeta[] }> {
    const db = await openCacheDb();
    if (!db) return { db: null, entries: [], pinned: [] };
    const tx = db.transaction([STORE_ENTRIES, STORE_PINNED], 'readonly');
    const [entries, pinned] = await Promise.all([
      idbReq(tx.objectStore(STORE_ENTRIES).getAll() as IDBRequest<StoredCacheEntry[]>),
      idbReq(tx.objectStore(STORE_PINNED).getAll() as IDBRequest<StoredPinnedMeta[]>)
    ]);
    return { db, entries: entries || [], pinned: pinned || [] };
  }

  async function evictInDb(db: IDBDatabase, maxTempBytes: number, keepKey?: string): Promise<void> {
    const tx = db.transaction([STORE_ENTRIES, STORE_PINNED], 'readwrite');
    const entryStore = tx.objectStore(STORE_ENTRIES);
    const pinnedStore = tx.objectStore(STORE_PINNED);
    const [entries, pinned] = await Promise.all([
      idbReq(entryStore.getAll() as IDBRequest<StoredCacheEntry[]>),
      idbReq(pinnedStore.getAll() as IDBRequest<StoredPinnedMeta[]>)
    ]);
    const pinnedIds = new Set((pinned || []).map(p => p.bookId));
    const keysToDelete = planUnpinnedEviction(entries || [], pinnedIds, maxTempBytes, keepKey);
    if (!keysToDelete.length) return;
    for (const key of keysToDelete) entryStore.delete(key);
    await waitTx(tx);
  }

  async function getStats(): Promise<TtsDiskCacheStats> {
    const { entries, pinned } = await readAll();
    return computeCacheStats(entries, pinned);
  }

  async function getByKey(cacheKey: string): Promise<TtsCachedAudioResult | null> {
    if (!cacheKey) return null;
    const db = await openCacheDb();
    if (!db) return null;
    try {
      const tx = db.transaction(STORE_ENTRIES, 'readwrite');
      const store = tx.objectStore(STORE_ENTRIES);
      const entry = await idbReq(store.get(cacheKey) as IDBRequest<StoredCacheEntry | undefined>);
      if (!entry?.blob) return null;
      const ts = now();
      if (ts - entry.lastAccessAt > ACCESS_TOUCH_INTERVAL_MS) {
        entry.lastAccessAt = ts;
        store.put(entry);
      }
      return {
        blob: entry.blob,
        contentType: entry.contentType || entry.blob.type || 'audio/mpeg',
        sizeBytes: entry.sizeBytes || entry.blob.size
      };
    } catch {
      return null;
    }
  }

  return {
    getByKey,
    getByHash: keyHash => getByKey(keyHash),

    async listBookEntries(bookId) {
      if (!bookId) return [];
      const { entries, pinned } = await readAll();
      const isPinned = pinned.some(p => p.bookId === bookId);
      return formatBookEntries(entries, bookId, isPinned);
    },

    async put(params, maxTempBytes) {
      const db = await openCacheDb();
      if (!db) return createEmptyTtsCacheStats();
      const ts = now();
      const tx = db.transaction([STORE_ENTRIES, STORE_PINNED], 'readwrite');
      if (params.pinned) {
        tx.objectStore(STORE_PINNED).put({
          bookId: params.bookId,
          bookTitle: params.bookTitle,
          pinnedAt: ts
        } satisfies StoredPinnedMeta);
      }
      tx.objectStore(STORE_ENTRIES).put({
        cacheKey: params.cacheKey,
        bookId: params.bookId,
        bookTitle: params.bookTitle,
        chapterIndex: params.chapterIndex,
        chunkId: params.chunkId,
        contentType: params.contentType,
        sizeBytes: params.blob.size,
        createdAt: ts,
        lastAccessAt: ts,
        blob: params.blob,
        ...(params.textHash ? { textHash: params.textHash } : {}),
        ...(typeof params.builtRate === 'number' ? { builtRate: params.builtRate } : {}),
        ...(params.providerType ? { providerType: params.providerType } : {}),
        ...(params.providerId ? { providerId: params.providerId } : {})
      } satisfies StoredCacheEntry);
      await waitTx(tx);
      await evictInDb(db, maxTempBytes, params.cacheKey);
      return getStats();
    },

    async hasKeys(cacheKeys) {
      const unique = Array.from(new Set(cacheKeys.filter(Boolean)));
      if (!unique.length) return new Set();
      const { entries } = await readAll();
      const existing = new Set(entries.map(e => e.cacheKey));
      return new Set(unique.filter(k => existing.has(k)));
    },

    getStats,

    async setBookPinned(bookId, bookTitle, pinned, maxTempBytes) {
      const db = await openCacheDb();
      if (!db) return createEmptyTtsCacheStats();
      const tx = db.transaction(STORE_PINNED, 'readwrite');
      if (pinned) {
        tx.objectStore(STORE_PINNED).put({ bookId, bookTitle, pinnedAt: now() } satisfies StoredPinnedMeta);
      } else {
        tx.objectStore(STORE_PINNED).delete(bookId);
      }
      await waitTx(tx);
      if (!pinned) await evictInDb(db, maxTempBytes);
      return getStats();
    },

    async evictUnpinned(maxTempBytes) {
      const db = await openCacheDb();
      if (!db) return createEmptyTtsCacheStats();
      await evictInDb(db, maxTempBytes);
      return getStats();
    },

    async clear(target) {
      const db = await openCacheDb();
      if (!db) return createEmptyTtsCacheStats();
      const { entries, pinned } = await readAll();
      const pinnedIds = new Set(pinned.map(p => p.bookId));
      const tx = db.transaction([STORE_ENTRIES, STORE_PINNED], 'readwrite');
      const entryStore = tx.objectStore(STORE_ENTRIES);
      const pinnedStore = tx.objectStore(STORE_PINNED);
      if (target.mode === 'all') {
        entryStore.clear();
        pinnedStore.clear();
      } else if (target.mode === 'temp') {
        for (const e of entries) {
          if (!pinnedIds.has(e.bookId)) entryStore.delete(e.cacheKey);
        }
      } else if (target.mode === 'book' && target.bookId) {
        pinnedStore.delete(target.bookId);
        for (const e of entries) {
          if (e.bookId === target.bookId) entryStore.delete(e.cacheKey);
        }
      }
      await waitTx(tx);
      return getStats();
    }
  };
}

/* ----------------------------------------------------------------------------
   Adapter 1c：内存测试后端（与 IndexedDB 共享同一套统计、LRU 与节流规则）
   -------------------------------------------------------------------------- */

export interface MemoryTtsCacheBackendOptions {
  now?: () => number;
  onWrite?: () => void;
  hashAliases?: Record<string, string>;
}

export function createMemoryTtsCacheBackend(
  options: MemoryTtsCacheBackendOptions = {}
): TtsAudioCacheBackend {
  const now = options.now ?? Date.now;
  const entries = new Map<string, StoredCacheEntry>();
  const pinned = new Map<string, StoredPinnedMeta>();

  function stats(): TtsDiskCacheStats {
    return computeCacheStats(Array.from(entries.values()), Array.from(pinned.values()));
  }

  function evict(maxTempBytes: number, keepKey?: string): void {
    const pinnedIds = new Set(pinned.keys());
    const toDelete = planUnpinnedEviction(Array.from(entries.values()), pinnedIds, maxTempBytes, keepKey);
    for (const key of toDelete) entries.delete(key);
  }

  function readByKey(cacheKey: string): TtsCachedAudioResult | null {
    const entry = entries.get(cacheKey);
    if (!entry?.blob) return null;
    const ts = now();
    if (ts - entry.lastAccessAt > ACCESS_TOUCH_INTERVAL_MS) {
      entry.lastAccessAt = ts;
    }
    return {
      blob: entry.blob,
      contentType: entry.contentType || entry.blob.type || 'audio/mpeg',
      sizeBytes: entry.sizeBytes || entry.blob.size
    };
  }

  return {
    async getByKey(cacheKey) {
      if (!cacheKey) return null;
      return readByKey(cacheKey);
    },

    async getByHash(keyHash) {
      if (!keyHash) return null;
      const mapped = options.hashAliases?.[keyHash];
      return readByKey(mapped ?? keyHash);
    },

    async listBookEntries(bookId) {
      if (!bookId) return [];
      return formatBookEntries(Array.from(entries.values()), bookId, pinned.has(bookId));
    },

    async put(params, maxTempBytes) {
      options.onWrite?.();
      const ts = now();
      if (params.pinned) {
        pinned.set(params.bookId, {
          bookId: params.bookId,
          bookTitle: params.bookTitle,
          pinnedAt: ts
        });
      }
      entries.set(params.cacheKey, {
        cacheKey: params.cacheKey,
        bookId: params.bookId,
        bookTitle: params.bookTitle,
        chapterIndex: params.chapterIndex,
        chunkId: params.chunkId,
        contentType: params.contentType,
        sizeBytes: params.blob.size,
        createdAt: ts,
        lastAccessAt: ts,
        blob: params.blob,
        ...(params.textHash ? { textHash: params.textHash } : {}),
        ...(typeof params.builtRate === 'number' ? { builtRate: params.builtRate } : {}),
        ...(params.providerType ? { providerType: params.providerType } : {}),
        ...(params.providerId ? { providerId: params.providerId } : {})
      });
      evict(maxTempBytes, params.cacheKey);
      return stats();
    },

    async hasKeys(cacheKeys) {
      const found = new Set<string>();
      for (const k of cacheKeys) {
        if (k && entries.has(k)) found.add(k);
      }
      return found;
    },

    async getStats() {
      return stats();
    },

    async setBookPinned(bookId, bookTitle, isPinned, maxTempBytes) {
      if (isPinned) {
        pinned.set(bookId, { bookId, bookTitle, pinnedAt: now() });
      } else {
        pinned.delete(bookId);
        evict(maxTempBytes);
      }
      return stats();
    },

    async evictUnpinned(maxTempBytes) {
      evict(maxTempBytes);
      return stats();
    },

    async clear(target) {
      if (target.mode === 'all') {
        entries.clear();
        pinned.clear();
      } else if (target.mode === 'temp') {
        for (const [key, entry] of entries) {
          if (!pinned.has(entry.bookId)) entries.delete(key);
        }
      } else if (target.mode === 'book' && target.bookId) {
        pinned.delete(target.bookId);
        for (const [key, entry] of entries) {
          if (entry.bookId === target.bookId) entries.delete(key);
        }
      }
      return stats();
    }
  };
}

/* ----------------------------------------------------------------------------
   Adapter 2 & 3：配置存储与浏览器文件交付
   -------------------------------------------------------------------------- */

function getBrowserConfigStore(): TtsCacheConfigStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function createMemoryTtsConfigStore(
  initial: Record<string, string> = {}
): TtsCacheConfigStore {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); }
  };
}

function createBrowserDownloadDelivery(): TtsAudioFileDelivery {
  return {
    deliver(fileName, bytes, mimeType) {
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const blob = new Blob([ab], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5_000);
    }
  };
}

/* ----------------------------------------------------------------------------
   核心深模块工厂与默认惰性单例
   -------------------------------------------------------------------------- */

export function createTtsAudioCache(deps: TtsAudioCacheDependencies = {}): TtsAudioCache {
  const explicitBackend = deps.backend;
  const resolveBackend: () => TtsAudioCacheBackend = typeof explicitBackend === 'function'
    ? explicitBackend
    : () => explicitBackend ?? (getWindowNativeInvoke()
      ? createNativeTtsCacheBackend()
      : createIndexedDbTtsCacheBackend({ now: deps.now }));
  const hasExplicitConfigStore = 'configStore' in deps;
  const resolveConfigStore = () => (hasExplicitConfigStore ? deps.configStore ?? null : getBrowserConfigStore());
  const delivery = deps.fileDelivery ?? createBrowserDownloadDelivery();

  // 内部 FIFO 串行突变队列：前次抛错不毒化后续任务
  let mutationTail: Promise<unknown> = Promise.resolve();
  function enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
    const next = mutationTail.then(task, task);
    mutationTail = next.then(() => undefined, () => undefined);
    return next;
  }

  function getConfig(): TtsAudioCacheConfig {
    const store = resolveConfigStore();
    if (!store) return { enabled: true, tempLimitMb: DEFAULT_TEMP_CACHE_LIMIT_MB };
    let enabled = true;
    let tempLimitMb: TtsTempCacheLimitMb = DEFAULT_TEMP_CACHE_LIMIT_MB;
    try {
      enabled = parseEnabledFlag(store.getItem(TTS_DISK_CACHE_ENABLED_KEY));
    } catch {
      enabled = true;
    }
    try {
      const parsed = Number.parseInt(store.getItem(TTS_TEMP_CACHE_LIMIT_KEY) || '', 10);
      tempLimitMb = normalizeTempLimitMb(parsed);
    } catch {
      tempLimitMb = DEFAULT_TEMP_CACHE_LIMIT_MB;
    }
    return { enabled, tempLimitMb };
  }

  function writeConfigItem(key: string, value: string): void {
    try {
      resolveConfigStore()?.setItem(key, value);
    } catch {
      // 忽略无痕模式等存储受限错误
    }
  }

  function tempLimitBytes(): number {
    return getConfig().tempLimitMb * 1024 * 1024;
  }

  async function get(lookup: TtsAudioLookup): Promise<TtsCachedAudioResult | null> {
    const backend = resolveBackend();
    if (typeof lookup === 'string') {
      if (!lookup) return null;
      try {
        return await backend.getByKey(lookup);
      } catch {
        return null;
      }
    }
    if (lookup.cacheKey) {
      try {
        const hit = await backend.getByKey(lookup.cacheKey);
        if (hit) return hit;
      } catch {
        // 继续尝试 keyHash 回退
      }
    }
    if (lookup.keyHash) {
      try {
        return await backend.getByHash(lookup.keyHash);
      } catch {
        return null;
      }
    }
    return null;
  }

  async function put(input: TtsCachePutInput): Promise<TtsCachePutResult> {
    const persistence = input.persistence ?? 'auto';
    const isPinned = persistence === 'pinned';

    if (!isPinned) {
      if (!getConfig().enabled) return { persisted: false, stats: null };
      if (!input.cacheKey || !input.bookId || !input.blob || input.blob.size <= 0) {
        return { persisted: false, stats: null };
      }
    } else if (!input.cacheKey || !input.bookId || !input.blob || input.blob.size <= 0) {
      throw new Error('受保护音频缓存写入参数不完整');
    }

    const normalized: NormalizedPutParams = {
      cacheKey: input.cacheKey,
      bookId: input.bookId,
      bookTitle: input.bookTitle || '',
      chapterIndex: input.chapterIndex ?? 0,
      chunkId: input.chunkId || input.cacheKey,
      blob: input.blob,
      contentType: input.contentType || input.blob.type || 'audio/mpeg',
      pinned: isPinned,
      textHash: input.textHash,
      builtRate: input.builtRate,
      providerType: input.providerType,
      providerId: input.providerId
    };

    if (!isPinned) {
      try {
        const stats = await enqueueMutation(() => resolveBackend().put(normalized, tempLimitBytes()));
        return { persisted: true, stats };
      } catch {
        return { persisted: false, stats: null };
      }
    }

    const stats = await enqueueMutation(() => resolveBackend().put(normalized, tempLimitBytes()));
    return { persisted: true, stats };
  }

  async function getStats(): Promise<TtsDiskCacheStats> {
    try {
      return await resolveBackend().getStats();
    } catch {
      return createEmptyTtsCacheStats();
    }
  }

  async function exportChapter(params: TtsCacheExportChapterParams): Promise<TtsCacheExportResult | null> {
    const backend = resolveBackend();
    if (backend.exportChapter) {
      return backend.exportChapter(params);
    }

    const loaded: Array<{ bytes: Uint8Array; pauseBefore: boolean; contentType: string }> = [];
    for (const item of params.items) {
      const hit = await get(item);
      if (!hit) throw new Error('章节尚未完全缓存，请先完成有声书制作');
      loaded.push({
        bytes: new Uint8Array(await hit.blob.arrayBuffer()),
        pauseBefore: item.pauseBefore,
        contentType: hit.contentType
      });
    }
    const stitched = stitchChapterAudioBytes(loaded);
    const fileName = buildExportChapterFileName(params.chapterIndex, params.chapterTitle, stitched.ext);
    await delivery.deliver(fileName, stitched.bytes, stitched.mimeType);
    return {
      fileName,
      sizeBytes: stitched.bytes.byteLength,
      ext: stitched.ext
    };
  }

  async function exportChapters(params: {
    bookTitle: string;
    chapters: TtsCacheExportChapterParams[];
  }): Promise<TtsCacheBatchExportResult | null> {
    const backend = resolveBackend();
    if (backend.exportChapters) {
      return backend.exportChapters(params);
    }
    let exportedCount = 0;
    let totalBytes = 0;
    for (const ch of params.chapters) {
      const res = await exportChapter(ch);
      if (res) {
        exportedCount++;
        totalBytes += res.sizeBytes;
      }
    }
    return { exportedCount, totalBytes };
  }

  return {
    limitOptions: TTS_TEMP_CACHE_LIMIT_OPTIONS,
    get,
    put,

    async hasKeys(cacheKeys) {
      const unique = Array.from(new Set(cacheKeys.filter(Boolean)));
      if (!unique.length) return new Set();
      try {
        return await resolveBackend().hasKeys(unique);
      } catch {
        return new Set();
      }
    },

    async listBookEntries(bookId) {
      if (!bookId) return [];
      try {
        return await resolveBackend().listBookEntries(bookId);
      } catch {
        return [];
      }
    },

    getStats,
    getConfig,

    setEnabled(enabled) {
      writeConfigItem(TTS_DISK_CACHE_ENABLED_KEY, enabled ? '1' : '0');
      return getConfig();
    },

    async setTempLimitMb(mb) {
      const safe = normalizeTempLimitMb(mb);
      writeConfigItem(TTS_TEMP_CACHE_LIMIT_KEY, String(safe));
      const stats = await enqueueMutation(() => resolveBackend().evictUnpinned(safe * 1024 * 1024));
      return { tempLimitMb: safe, stats };
    },

    async pinBook(bookId, bookTitle, pinned = true) {
      if (!bookId) return getStats();
      return enqueueMutation(() => resolveBackend().setBookPinned(bookId, bookTitle, pinned, tempLimitBytes()));
    },

    async clear(target) {
      if (target.mode === 'book' && !target.bookId) return getStats();
      return enqueueMutation(() => resolveBackend().clear(target));
    },

    exportChapter,
    exportChapters
  };
}

let cachedDefaultBackend: TtsAudioCacheBackend | null = null;
let cachedDefaultBackendIsNative: boolean | null = null;

function resolveDefaultBackend(): TtsAudioCacheBackend {
  const isNative = Boolean(getWindowNativeInvoke());
  if (!cachedDefaultBackend || cachedDefaultBackendIsNative !== isNative) {
    cachedDefaultBackend = isNative
      ? createNativeTtsCacheBackend()
      : createIndexedDbTtsCacheBackend();
    cachedDefaultBackendIsNative = isNative;
  }
  return cachedDefaultBackend;
}

/** 全局默认单例：首次调用时惰性探测原生桥接，Node 环境导入零副作用。 */
export const ttsAudioCache: TtsAudioCache = createTtsAudioCache({
  backend: resolveDefaultBackend
});
