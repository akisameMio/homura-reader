/* ============================================================================
   HOMURA · 原生文件存档
   ----------------------------------------------------------------------------
   Android WebView 的 IndexedDB Blob / OPFS 在部分机型上无法跨进程可靠恢复；
   桌面端原生 ZIP 会话也需要一个 Rust 可访问的稳定路径。Tauri 包把原文件
   写进应用私有 AppData，只把相对路径存进 IndexedDB。
   ========================================================================== */

import { BaseDirectory, SeekMode, mkdir, open, readFile, remove, stat, writeFile } from '@tauri-apps/plugin-fs';
import { canUseNativeBridge } from './nativeRuntime.ts';
import { clearNativeArchiveBookCache, clearNativeArchiveCache } from './nativeArchive.ts';
import { isAndroid } from './platform.ts';
import { sanitizeFileSegment } from './utils.ts';
import type { RangeSource } from './webdavBooks.ts';

const ROOT_DIR = 'homura-native-sources';
const BASE_DIR = BaseDirectory.AppData;
const RANGE_CHUNK_BYTES = 1024 * 1024;
const DEFAULT_CACHE_BLOCK_BYTES = 256 * 1024;
const DEFAULT_MAX_CACHEABLE_READ_BYTES = 1024 * 1024;
const DEFAULT_IDLE_CLOSE_MS = 12_000;

export interface NativeRangeFileHandle {
  seek(offset: number, whence: number): Promise<unknown>;
  read(buffer: Uint8Array): Promise<number | null>;
  close(): Promise<void>;
}

export interface PooledRangeSourceOptions {
  size: number;
  openHandle: () => Promise<NativeRangeFileHandle>;
  blockSize?: number;
  maxCachedBlocks?: number;
  maxCacheableReadBytes?: number;
  idleCloseMs?: number;
  seekStartMode?: number;
  onClose?: () => void;
}

const activeNativeSources = new Map<string, Set<RangeSource>>();

function registerNativeSource(path: string, source: RangeSource) {
  let set = activeNativeSources.get(path);
  if (!set) {
    set = new Set();
    activeNativeSources.set(path, set);
  }
  set.add(source);
}

function unregisterNativeSource(path: string, source: RangeSource) {
  const set = activeNativeSources.get(path);
  if (!set) return;
  set.delete(source);
  if (set.size === 0) activeNativeSources.delete(path);
}

async function closeNativeSourcesMatching(predicate: (path: string) => boolean) {
  const targets: RangeSource[] = [];
  for (const [path, set] of activeNativeSources.entries()) {
    if (predicate(path)) targets.push(...set);
  }
  await Promise.all(targets.map(source => Promise.resolve(source.close?.()).catch(() => {})));
}

export interface BlockCachedRangeSourceOptions {
  size: number;
  readRange: (start: number, length: number) => Promise<Uint8Array>;
  blockSize?: number;
  maxCachedBlocks?: number;
  maxCacheableReadBytes?: number;
  onClose?: () => Promise<void> | void;
  createClosedError?: () => Error;
  createInvalidRangeError?: () => Error;
}

export function createBlockCachedRangeSource(options: BlockCachedRangeSourceOptions): RangeSource {
  const {
    size,
    readRange,
    blockSize = DEFAULT_CACHE_BLOCK_BYTES,
    maxCachedBlocks = isAndroid ? 12 : 24,
    maxCacheableReadBytes = DEFAULT_MAX_CACHEABLE_READ_BYTES,
    onClose,
    createClosedError = () => new Error('原生存档读取器已关闭'),
    createInvalidRangeError = () => new Error('原生存档读取范围无效')
  } = options;

  let closeTask: Promise<void> | null = null;
  const blockCache = new Map<number, Uint8Array>();
  const inflightBlocks = new Map<number, Promise<Uint8Array>>();

  const rememberBlock = (blockIndex: number, bytes: Uint8Array) => {
    if (closeTask || maxCachedBlocks <= 0) return;
    blockCache.delete(blockIndex);
    blockCache.set(blockIndex, bytes);
    while (blockCache.size > maxCachedBlocks) {
      const oldest = blockCache.keys().next().value;
      if (oldest !== undefined) blockCache.delete(oldest);
    }
  };

  const loadBlock = (blockIndex: number): Promise<Uint8Array> => {
    const cached = blockCache.get(blockIndex);
    if (cached) {
      blockCache.delete(blockIndex);
      blockCache.set(blockIndex, cached);
      return Promise.resolve(cached);
    }
    const inflight = inflightBlocks.get(blockIndex);
    if (inflight) return inflight;

    const blockStart = blockIndex * blockSize;
    const blockLen = Math.min(blockSize, size - blockStart);
    const task = readRange(blockStart, blockLen)
      .then(bytes => {
        rememberBlock(blockIndex, bytes);
        return bytes;
      })
      .finally(() => {
        if (inflightBlocks.get(blockIndex) === task) inflightBlocks.delete(blockIndex);
      });
    inflightBlocks.set(blockIndex, task);
    return task;
  };

  return {
    size,
    get closed() {
      return closeTask !== null;
    },
    async read(start: number, end: number) {
      if (closeTask) throw createClosedError();
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end > size) {
        throw createInvalidRangeError();
      }
      const total = end - start;
      if (total === 0) return new Uint8Array(0);
      if (maxCachedBlocks <= 0 || blockSize <= 0 || total > maxCacheableReadBytes) {
        return await readRange(start, total);
      }

      const firstBlock = Math.floor(start / blockSize);
      const lastBlock = Math.floor((end - 1) / blockSize);
      const output = new Uint8Array(total);
      let written = 0;
      for (let blockIdx = firstBlock; blockIdx <= lastBlock; blockIdx++) {
        const blockBytes = await loadBlock(blockIdx);
        const blockStart = blockIdx * blockSize;
        const sliceStart = Math.max(start, blockStart) - blockStart;
        const sliceEnd = Math.min(end, blockStart + blockBytes.byteLength) - blockStart;
        // 拷贝进独立 output 缓冲区，避免 pdf.js Worker transfer detach 缓存中的 ArrayBuffer
        output.set(blockBytes.subarray(sliceStart, sliceEnd), written);
        written += sliceEnd - sliceStart;
      }
      return output;
    },
    async readUncached(start: number, end: number) {
      if (closeTask) throw createClosedError();
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end > size) {
        throw createInvalidRangeError();
      }
      const total = end - start;
      if (total === 0) return new Uint8Array(0);
      if (maxCachedBlocks > 0 && blockSize > 0) {
        const firstBlock = Math.floor(start / blockSize);
        const lastBlock = Math.floor((end - 1) / blockSize);
        if (firstBlock === lastBlock) {
          const cached = blockCache.get(firstBlock);
          if (cached) {
            const blockStart = firstBlock * blockSize;
            const sliceStart = start - blockStart;
            const sliceEnd = end - blockStart;
            if (sliceEnd <= cached.byteLength) {
              blockCache.delete(firstBlock);
              blockCache.set(firstBlock, cached);
              return cached.slice(sliceStart, sliceEnd);
            }
          }
        }
      }
      return await readRange(start, total);
    },
    close() {
      if (!closeTask) {
        blockCache.clear();
        inflightBlocks.clear();
        closeTask = Promise.resolve().then(() => onClose?.());
      }
      return closeTask;
    }
  };
}

export function createPooledRangeSource(options: PooledRangeSourceOptions): RangeSource {
  const {
    size,
    openHandle,
    blockSize = DEFAULT_CACHE_BLOCK_BYTES,
    maxCachedBlocks = isAndroid ? 12 : 24,
    maxCacheableReadBytes = DEFAULT_MAX_CACHEABLE_READ_BYTES,
    idleCloseMs = DEFAULT_IDLE_CLOSE_MS,
    seekStartMode = SeekMode.Start,
    onClose
  } = options;

  let handle: NativeRangeFileHandle | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let ioQueue: Promise<unknown> = Promise.resolve();
  let closing = false;

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const closeHandleNow = async () => {
    clearIdleTimer();
    const current = handle;
    handle = null;
    if (current) await current.close().catch(() => {});
  };

  const scheduleIdleClose = () => {
    clearIdleTimer();
    if (closing || idleCloseMs <= 0 || !handle) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      void runIo(() => closeHandleNow());
    }, idleCloseMs);
  };

  const runIo = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = ioQueue.catch(() => {}).then(fn);
    ioQueue = task.catch(() => {});
    return task;
  };

  const readUncached = (start: number, length: number): Promise<Uint8Array> => runIo(async () => {
    if (closing) throw new Error('原生存档读取器已关闭');
    clearIdleTimer();
    try {
      const reused = handle !== null;
      if (!handle) handle = await openHandle();
      try {
        return await readExactFromHandle(handle, start, length);
      } catch (err) {
        await closeHandleNow();
        if (!reused || closing) throw err;
        // 复用句柄可能因系统挂起/文件描述符失效而报错，自动重开并重试一次
        handle = await openHandle();
        try {
          return await readExactFromHandle(handle, start, length);
        } catch (retryError) {
          await closeHandleNow();
          throw retryError;
        }
      }
    } finally {
      scheduleIdleClose();
    }
  });

  const readExactFromHandle = async (active: NativeRangeFileHandle, start: number, length: number): Promise<Uint8Array> => {
    const output = new Uint8Array(length);
    await active.seek(start, seekStartMode);
    let written = 0;
    while (written < length) {
      const chunkLen = Math.min(RANGE_CHUNK_BYTES, length - written);
      const buf = new Uint8Array(chunkLen);
      const n = await active.read(buf);
      if (n === null || n <= 0) throw new Error('原生存档读取不完整');
      output.set(buf.subarray(0, n), written);
      written += n;
    }
    return output;
  };

  return createBlockCachedRangeSource({
    size,
    readRange: readUncached,
    blockSize,
    maxCachedBlocks,
    maxCacheableReadBytes,
    onClose: () => {
      closing = true;
      clearIdleTimer();
      return runIo(closeHandleNow).finally(onClose);
    }
  });
}

export function canUseNativeStorage() {
  return canUseNativeBridge();
}

function safeSegment(name: unknown) {
  return sanitizeFileSegment(name, { maxChars: 160, maxBytes: 200 });
}

export function assertValidNativeSourcePath(path: string) {
  if (typeof path !== 'string' || !path.startsWith(`${ROOT_DIR}/`) || /[\\\u0000-\u001f\u007f]/.test(path)) {
    throw new Error('原生存档路径越界或非法');
  }
  const segments = path.split('/');
  if (segments.length < 3 || segments[0] !== ROOT_DIR || segments.some(seg => !seg || seg === '.' || seg === '..')) {
    throw new Error('原生存档路径越界或非法');
  }
  return path;
}

function dirname(path: string) {
  const index = path.lastIndexOf('/');
  return index > 0 ? path.slice(0, index) : ROOT_DIR;
}

export function nativeFilePath(bookId: unknown, relativePath: unknown) {
  const bookDir = safeSegment(bookId);
  const segments = String(relativePath || 'source')
    .split('/')
    .filter(Boolean)
    .map(safeSegment);
  return [ROOT_DIR, bookDir, ...segments].join('/');
}

export async function putNativeFile(path: string, blob: Blob) {
  if (!canUseNativeStorage()) throw new Error('原生文件存档不可用');
  if (!(blob instanceof Blob)) throw new Error('原文件不是 Blob');
  assertValidNativeSourcePath(path);

  await mkdir(dirname(path), { baseDir: BASE_DIR, recursive: true });
  // 用流分块写，避免把整本漫画一次性序列化成巨大的 IPC 字节数组。
  await writeFile(path, blob.stream(), { baseDir: BASE_DIR });
  const info = await stat(path, { baseDir: BASE_DIR });
  if (info.size !== blob.size) {
    await remove(path, { baseDir: BASE_DIR }).catch(() => {});
    throw new Error(`原生存档回读大小不一致：${info.size} / ${blob.size}`);
  }
  return path;
}

export async function getNativeFile(path: string) {
  assertValidNativeSourcePath(path);
  const bytes = await readFile(path, { baseDir: BASE_DIR });
  return new Blob([bytes]);
}

// 按字节区间读取原生存档文件（复用句柄 + 256KB 对齐分块 LRU 缓存，降低 Android Tauri IPC 往返）
export async function openNativeStorageRangeSource(path: string, expectedSize?: number): Promise<RangeSource> {
  if (!canUseNativeStorage()) throw new Error('原生文件存档不可用');
  assertValidNativeSourcePath(path);
  const info = await stat(path, { baseDir: BASE_DIR });
  const size = Number(info.size);
  if (!Number.isSafeInteger(size) || size < 1) {
    throw new Error('原生存档文件大小无效');
  }
  if (typeof expectedSize === 'number' && expectedSize > 0 && size !== expectedSize) {
    throw new Error(`原生存档文件大小不一致：${size} / ${expectedSize}`);
  }
  const source = createPooledRangeSource({
    size,
    openHandle: () => open(path, { read: true, baseDir: BASE_DIR }),
    onClose: () => unregisterNativeSource(path, source)
  });
  registerNativeSource(path, source);
  return source;
}

export async function removeNativeFile(path: string) {
  assertValidNativeSourcePath(path);
  await closeNativeSourcesMatching(activePath => activePath === path);
  await remove(path, { baseDir: BASE_DIR }).catch(() => {});
}

export async function removeNativeBookDir(bookId: string | null | undefined) {
  if (!canUseNativeStorage() || !bookId) return;
  const prefix = `${ROOT_DIR}/${safeSegment(bookId)}/`;
  await closeNativeSourcesMatching(activePath => activePath.startsWith(prefix));
  await clearNativeArchiveBookCache(bookId).catch(() => {});
  await remove(`${ROOT_DIR}/${safeSegment(bookId)}`, {
    baseDir: BASE_DIR,
    recursive: true
  }).catch(() => {});
}

export async function clearNativeSources() {
  if (!canUseNativeStorage()) return;
  await closeNativeSourcesMatching(() => true);
  await clearNativeArchiveCache().catch(() => {});
  await remove(ROOT_DIR, { baseDir: BASE_DIR, recursive: true }).catch(() => {});
}
