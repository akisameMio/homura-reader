/* ============================================================================
   HOMURA · TTS 双层持久化音频缓存客户端（原生 AppData 优先 / Web IDB 回退）
   ----------------------------------------------------------------------------
   - Tauri（桌面 + Android）：调用 src-tauri/src/tts_audio_cache.rs 将音频落盘
     至 `<AppData>/homura-tts-cache/`，规避 WebView 配额与静默回收风险；
   - 纯 Web 浏览器：回退至独立 IndexedDB `homura_tts_audio_cache`（与书架
     `homura_shelf` 完全隔离）。
   - 严禁导入 vue / pinia / @tauri-apps/api。
   ========================================================================== */

import { base64ToBytes, canUseNativeBridge } from './nativeRuntime.ts';
import { stitchWavBytesJs } from './ttsAudiobookMaker.ts';

export const TTS_DISK_CACHE_ENABLED_KEY = 'homura_tts_disk_cache_enabled';
export const TTS_TEMP_CACHE_LIMIT_KEY = 'homura_tts_temp_cache_limit_mb';
export const TTS_TEMP_CACHE_LIMIT_OPTIONS = [200, 500, 1024, 2048] as const;
export type TtsTempCacheLimitMb = typeof TTS_TEMP_CACHE_LIMIT_OPTIONS[number];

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

export interface TtsCachePutParams {
  cacheKey: string;
  bookId: string;
  bookTitle: string;
  chapterIndex: number;
  chunkId: string;
  blob: Blob;
  contentType: string;
  pinned?: boolean;
  textHash?: string;
  builtRate?: number;
  providerType?: string;
  providerId?: string;
}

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

const EMPTY_STATS: TtsDiskCacheStats = {
  totalBytes: 0,
  tempBytes: 0,
  pinnedBytes: 0,
  totalEntries: 0,
  tempEntries: 0,
  pinnedEntries: 0,
  books: []
};

export function readTtsDiskCacheEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(TTS_DISK_CACHE_ENABLED_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function writeTtsDiskCacheEnabled(enabled: boolean): boolean {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TTS_DISK_CACHE_ENABLED_KEY, enabled ? '1' : '0');
    }
  } catch {
    // 忽略存储受限
  }
  return enabled;
}

export function readTtsTempCacheLimitMb(): TtsTempCacheLimitMb {
  try {
    if (typeof localStorage === 'undefined') return 500;
    const parsed = Number.parseInt(localStorage.getItem(TTS_TEMP_CACHE_LIMIT_KEY) || '', 10);
    if (TTS_TEMP_CACHE_LIMIT_OPTIONS.includes(parsed as TtsTempCacheLimitMb)) {
      return parsed as TtsTempCacheLimitMb;
    }
  } catch {
    // 忽略存储受限
  }
  return 500;
}

export function writeTtsTempCacheLimitMb(mb: number): TtsTempCacheLimitMb {
  const safe = TTS_TEMP_CACHE_LIMIT_OPTIONS.includes(mb as TtsTempCacheLimitMb)
    ? (mb as TtsTempCacheLimitMb)
    : 500;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TTS_TEMP_CACHE_LIMIT_KEY, String(safe));
    }
  } catch {
    // 忽略存储受限
  }
  return safe;
}

function getTempLimitBytes(): number {
  return readTtsTempCacheLimitMb() * 1024 * 1024;
}

function getNativeCore() {
  if (typeof window === 'undefined' || !canUseNativeBridge()) return null;
  const core = window.__TAURI__?.core;
  return core && typeof core.invoke === 'function' ? core : null;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x4000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

/* ----------------------------------------------------------------------------
   纯 Web 回退：独立 IndexedDB（homura_tts_audio_cache）
   -------------------------------------------------------------------------- */

const IDB_NAME = 'homura_tts_audio_cache';
const IDB_VERSION = 1;
const STORE_ENTRIES = 'entries';
const STORE_PINNED = 'pinned_books';

interface IdbEntry {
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

interface IdbPinnedMeta {
  bookId: string;
  bookTitle: string;
  pinnedAt: number;
}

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

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function computeIdbStats(entries: IdbEntry[], pinnedList: IdbPinnedMeta[]): TtsDiskCacheStats {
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

async function idbReadAll(): Promise<{ db: IDBDatabase | null; entries: IdbEntry[]; pinned: IdbPinnedMeta[] }> {
  const db = await openCacheDb();
  if (!db) return { db: null, entries: [], pinned: [] };
  const tx = db.transaction([STORE_ENTRIES, STORE_PINNED], 'readonly');
  const [entries, pinned] = await Promise.all([
    idbReq(tx.objectStore(STORE_ENTRIES).getAll() as IDBRequest<IdbEntry[]>),
    idbReq(tx.objectStore(STORE_PINNED).getAll() as IDBRequest<IdbPinnedMeta[]>)
  ]);
  return { db, entries: entries || [], pinned: pinned || [] };
}

async function idbEvictUnpinned(db: IDBDatabase, maxTempBytes: number, keepKey?: string): Promise<void> {
  const tx = db.transaction([STORE_ENTRIES, STORE_PINNED], 'readwrite');
  const entryStore = tx.objectStore(STORE_ENTRIES);
  const pinnedStore = tx.objectStore(STORE_PINNED);
  const [entries, pinned] = await Promise.all([
    idbReq(entryStore.getAll() as IDBRequest<IdbEntry[]>),
    idbReq(pinnedStore.getAll() as IDBRequest<IdbPinnedMeta[]>)
  ]);
  const pinnedSet = new Set((pinned || []).map(p => p.bookId));
  let unpinnedBytes = 0;
  const candidates: IdbEntry[] = [];
  for (const e of entries || []) {
    if (pinnedSet.has(e.bookId)) continue;
    unpinnedBytes += e.sizeBytes;
    if (e.cacheKey !== keepKey) candidates.push(e);
  }
  if (unpinnedBytes <= maxTempBytes) return;
  candidates.sort((a, b) => a.lastAccessAt - b.lastAccessAt);
  for (const c of candidates) {
    if (unpinnedBytes <= maxTempBytes) break;
    entryStore.delete(c.cacheKey);
    unpinnedBytes -= c.sizeBytes;
  }
  await new Promise<void>(resolve => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

/* ----------------------------------------------------------------------------
   对外统一接口
   -------------------------------------------------------------------------- */

export async function getCachedTtsAudio(cacheKey: string): Promise<TtsCachedAudioResult | null> {
  if (!cacheKey) return null;
  const core = getNativeCore();
  if (core) {
    try {
      const payload = await core.invoke('tts_cache_get', { cacheKey }) as {
        audioBase64?: string;
        contentType?: string;
        sizeBytes?: number;
      } | null;
      if (!payload?.audioBase64) return null;
      const bytes = base64ToBytes(payload.audioBase64);
      if (bytes.byteLength <= 0) return null;
      const mime = payload.contentType || 'audio/mpeg';
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      return {
        blob: new Blob([ab], { type: mime }),
        contentType: mime,
        sizeBytes: bytes.byteLength
      };
    } catch {
      return null;
    }
  }

  const db = await openCacheDb();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE_ENTRIES, 'readwrite');
    const store = tx.objectStore(STORE_ENTRIES);
    const entry = await idbReq(store.get(cacheKey) as IDBRequest<IdbEntry | undefined>);
    if (!entry?.blob) return null;
    const now = Date.now();
    if (now - entry.lastAccessAt > 60_000) {
      entry.lastAccessAt = now;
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

export async function getCachedTtsAudioByHash(keyHash: string): Promise<TtsCachedAudioResult | null> {
  if (!keyHash) return null;
  const core = getNativeCore();
  if (core) {
    try {
      const payload = await core.invoke('tts_cache_get_by_hash', { keyHash }) as {
        audioBase64?: string;
        contentType?: string;
        sizeBytes?: number;
      } | null;
      if (!payload?.audioBase64) return null;
      const bytes = base64ToBytes(payload.audioBase64);
      if (bytes.byteLength <= 0) return null;
      const mime = payload.contentType || 'audio/mpeg';
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      return {
        blob: new Blob([ab], { type: mime }),
        contentType: mime,
        sizeBytes: bytes.byteLength
      };
    } catch {
      return null;
    }
  }
  return getCachedTtsAudio(keyHash);
}

export async function getCachedTtsAudioByEntry(target: {
  cacheKey?: string;
  keyHash?: string;
}): Promise<TtsCachedAudioResult | null> {
  if (target.cacheKey) {
    const hit = await getCachedTtsAudio(target.cacheKey);
    if (hit) return hit;
  }
  if (target.keyHash) {
    return getCachedTtsAudioByHash(target.keyHash);
  }
  return null;
}

export async function listCachedBookAudioEntries(bookId: string): Promise<TtsCacheBookEntryInfo[]> {
  if (!bookId) return [];
  const core = getNativeCore();
  if (core) {
    try {
      const list = await core.invoke('tts_cache_list_book_entries', { bookId }) as TtsCacheBookEntryInfo[] | null;
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }
  const { entries, pinned } = await idbReadAll();
  const pinnedSet = new Set(pinned.map(p => p.bookId));
  const isPinned = pinnedSet.has(bookId);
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

export async function putCachedTtsAudio(params: TtsCachePutParams): Promise<TtsDiskCacheStats> {
  if (!params.cacheKey || !params.bookId || !params.blob || params.blob.size <= 0) {
    return getTtsDiskCacheStats();
  }
  const core = getNativeCore();
  if (core) {
    const bytes = new Uint8Array(await params.blob.arrayBuffer());
    return await core.invoke('tts_cache_put', {
      args: {
        cacheKey: params.cacheKey,
        bookId: params.bookId,
        bookTitle: params.bookTitle,
        chapterIndex: params.chapterIndex,
        chunkId: params.chunkId,
        audioBase64: bytesToBase64(bytes),
        contentType: params.contentType || params.blob.type || 'audio/mpeg',
        pinned: params.pinned ?? null,
        maxTempBytes: getTempLimitBytes(),
        textHash: params.textHash ?? null,
        builtRate: typeof params.builtRate === 'number' ? params.builtRate : null,
        providerType: params.providerType ?? null,
        providerId: params.providerId ?? null
      }
    }) as TtsDiskCacheStats;
  }

  const db = await openCacheDb();
  if (!db) return { ...EMPTY_STATS };
  const now = Date.now();
  const tx = db.transaction([STORE_ENTRIES, STORE_PINNED], 'readwrite');
  if (params.pinned) {
    tx.objectStore(STORE_PINNED).put({
      bookId: params.bookId,
      bookTitle: params.bookTitle,
      pinnedAt: now
    } satisfies IdbPinnedMeta);
  }
  tx.objectStore(STORE_ENTRIES).put({
    cacheKey: params.cacheKey,
    bookId: params.bookId,
    bookTitle: params.bookTitle,
    chapterIndex: params.chapterIndex,
    chunkId: params.chunkId,
    contentType: params.contentType || params.blob.type || 'audio/mpeg',
    sizeBytes: params.blob.size,
    createdAt: now,
    lastAccessAt: now,
    blob: params.blob,
    ...(params.textHash ? { textHash: params.textHash } : {}),
    ...(typeof params.builtRate === 'number' ? { builtRate: params.builtRate } : {}),
    ...(params.providerType ? { providerType: params.providerType } : {}),
    ...(params.providerId ? { providerId: params.providerId } : {})
  } satisfies IdbEntry);
  await new Promise<void>(resolve => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
  await idbEvictUnpinned(db, getTempLimitBytes(), params.cacheKey);
  return getTtsDiskCacheStats();
}

export async function checkCachedTtsKeys(cacheKeys: readonly string[]): Promise<Set<string>> {
  const unique = Array.from(new Set(cacheKeys.filter(Boolean)));
  if (!unique.length) return new Set();
  const core = getNativeCore();
  if (core) {
    try {
      const found = await core.invoke('tts_cache_has_batch', { cacheKeys: unique }) as string[];
      return new Set(found || []);
    } catch {
      return new Set();
    }
  }
  const { entries } = await idbReadAll();
  const existing = new Set(entries.map(e => e.cacheKey));
  return new Set(unique.filter(k => existing.has(k)));
}

export async function getTtsDiskCacheStats(): Promise<TtsDiskCacheStats> {
  const core = getNativeCore();
  if (core) {
    try {
      return await core.invoke('tts_cache_stats') as TtsDiskCacheStats;
    } catch {
      return { ...EMPTY_STATS };
    }
  }
  const { entries, pinned } = await idbReadAll();
  return computeIdbStats(entries, pinned);
}

export async function setTtsBookPinned(
  bookId: string,
  bookTitle: string,
  pinned: boolean
): Promise<TtsDiskCacheStats> {
  if (!bookId) return getTtsDiskCacheStats();
  const core = getNativeCore();
  if (core) {
    return await core.invoke('tts_cache_set_book_pinned', {
      bookId,
      bookTitle,
      pinned,
      maxTempBytes: getTempLimitBytes()
    }) as TtsDiskCacheStats;
  }
  const db = await openCacheDb();
  if (!db) return { ...EMPTY_STATS };
  const tx = db.transaction(STORE_PINNED, 'readwrite');
  if (pinned) {
    tx.objectStore(STORE_PINNED).put({ bookId, bookTitle, pinnedAt: Date.now() } satisfies IdbPinnedMeta);
  } else {
    tx.objectStore(STORE_PINNED).delete(bookId);
  }
  await new Promise<void>(resolve => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
  if (!pinned) {
    await idbEvictUnpinned(db, getTempLimitBytes());
  }
  return getTtsDiskCacheStats();
}

export async function clearTtsDiskCache(
  mode: 'temp' | 'book' | 'all',
  bookId?: string
): Promise<TtsDiskCacheStats> {
  const core = getNativeCore();
  if (core) {
    return await core.invoke('tts_cache_clear', {
      mode,
      bookId: bookId || null
    }) as TtsDiskCacheStats;
  }
  const db = await openCacheDb();
  if (!db) return { ...EMPTY_STATS };
  const { entries, pinned } = await idbReadAll();
  const pinnedSet = new Set(pinned.map(p => p.bookId));
  const tx = db.transaction([STORE_ENTRIES, STORE_PINNED], 'readwrite');
  const entryStore = tx.objectStore(STORE_ENTRIES);
  const pinnedStore = tx.objectStore(STORE_PINNED);
  if (mode === 'all') {
    entryStore.clear();
    pinnedStore.clear();
  } else if (mode === 'temp') {
    for (const e of entries) {
      if (!pinnedSet.has(e.bookId)) entryStore.delete(e.cacheKey);
    }
  } else if (mode === 'book' && bookId) {
    pinnedStore.delete(bookId);
    for (const e of entries) {
      if (e.bookId === bookId) entryStore.delete(e.cacheKey);
    }
  }
  await new Promise<void>(resolve => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
  return getTtsDiskCacheStats();
}

export async function exportTtsChapterAudio(
  params: TtsCacheExportChapterParams
): Promise<TtsCacheExportResult | null> {
  const core = getNativeCore();
  if (core) {
    return await core.invoke('tts_cache_export_chapter', { args: params }) as TtsCacheExportResult | null;
  }

  // 纯浏览器回退：从 IndexedDB 取出并拼接为 WAV 下载
  const loaded: Array<{ bytes: Uint8Array; pauseBefore: boolean; contentType: string }> = [];
  for (const item of params.items) {
    const hit = await getCachedTtsAudioByEntry(item);
    if (!hit) throw new Error('章节尚未完全缓存，请先完成有声书制作');
    loaded.push({
      bytes: new Uint8Array(await hit.blob.arrayBuffer()),
      pauseBefore: item.pauseBefore,
      contentType: hit.contentType
    });
  }
  if (!loaded.length) throw new Error('章节不包含可导出的音频块');
  const isWavChunk = (item: { bytes: Uint8Array; contentType: string }) => {
    const ct = item.contentType.toLowerCase();
    return ct.includes('wav')
      || (item.bytes.byteLength >= 12
        && item.bytes[0] === 0x52 && item.bytes[1] === 0x49 && item.bytes[2] === 0x46 && item.bytes[3] === 0x46
        && item.bytes[8] === 0x57 && item.bytes[9] === 0x41 && item.bytes[10] === 0x56 && item.bytes[11] === 0x45);
  };
  const isMp3Chunk = (item: { bytes: Uint8Array; contentType: string }) => {
    const ct = item.contentType.toLowerCase();
    return ct.includes('mpeg') || ct.includes('mp3')
      || (item.bytes.byteLength >= 3 && item.bytes[0] === 0x49 && item.bytes[1] === 0x44 && item.bytes[2] === 0x33)
      || (item.bytes.byteLength >= 2 && item.bytes[0] === 0xff && (item.bytes[1] & 0xe0) === 0xe0);
  };
  const isWav = isWavChunk(loaded[0]);
  if (isWav) {
    if (!loaded.every(isWavChunk)) {
      throw new Error('章节内包含不同格式的音频块，无法无损拼接');
    }
  } else if (isMp3Chunk(loaded[0])) {
    if (!loaded.every(item => !isWavChunk(item) && isMp3Chunk(item))) {
      throw new Error('章节内包含不同格式的音频块，无法无损拼接');
    }
  } else {
    throw new Error('当前音频格式暂不支持无损章节拼接导出');
  }
  const outBytes = isWav
    ? stitchWavBytesJs(loaded.map(l => ({ bytes: l.bytes, pauseBefore: l.pauseBefore })))
    : concatUint8Arrays(loaded.map(l => stripMp3TagsJs(l.bytes)));
  const ext = isWav ? 'wav' : 'mp3';
  const fileName = `${String(params.chapterIndex + 1).padStart(3, '0')}-${params.chapterTitle.replace(/[\\/:*?"<>|]/g, '_')}.${ext}`;
  const ab = outBytes.buffer.slice(outBytes.byteOffset, outBytes.byteOffset + outBytes.byteLength) as ArrayBuffer;
  const blob = new Blob([ab], { type: isWav ? 'audio/wav' : 'audio/mpeg' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
  return { fileName, sizeBytes: outBytes.byteLength, ext };
}

export async function exportTtsChaptersBatch(params: {
  bookTitle: string;
  chapters: TtsCacheExportChapterParams[];
}): Promise<TtsCacheBatchExportResult | null> {
  const core = getNativeCore();
  if (core) {
    return await core.invoke('tts_cache_export_chapters_dir', { args: params }) as TtsCacheBatchExportResult | null;
  }
  let exportedCount = 0;
  let totalBytes = 0;
  for (const ch of params.chapters) {
    const res = await exportTtsChapterAudio(ch);
    if (res) {
      exportedCount++;
      totalBytes += res.sizeBytes;
    }
  }
  return { exportedCount, totalBytes };
}

function stripMp3TagsJs(bytes: Uint8Array): Uint8Array {
  let start = 0;
  if (bytes.byteLength >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = ((bytes[6] & 0x7f) << 21)
      | ((bytes[7] & 0x7f) << 14)
      | ((bytes[8] & 0x7f) << 7)
      | (bytes[9] & 0x7f);
    const footer = (bytes[5] & 0x10) !== 0 ? 10 : 0;
    const skip = 10 + size + footer;
    if (skip < bytes.byteLength) start = skip;
  }
  let end = bytes.byteLength;
  if (end >= start + 128 && bytes[end - 128] === 0x54 && bytes[end - 127] === 0x41 && bytes[end - 126] === 0x47) {
    end -= 128;
  }
  return bytes.subarray(start, end);
}

function concatUint8Arrays(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}
