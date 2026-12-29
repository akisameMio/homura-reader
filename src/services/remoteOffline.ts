/* ============================================================================
   HOMURA · 云端书籍离线副本下载与清理
   ----------------------------------------------------------------------------
   将 WebDAV、Google Drive 或 OneDrive 云端书籍按 2 MiB 分片顺序下载到本地私有存储：
   Tauri 端写入 AppData（homura-native-sources），Web 端写入 OPFS。
   中断或失败时立即回收未完成文件，保留原始云端引用与书籍 ID 不变。
   ========================================================================== */

import type { BookSource, RangeSource } from '../types.ts';
import { GDriveBooksClient } from './gdriveBooks.ts';
import { OneDriveBooksClient } from './onedriveBooks.ts';
import {
  canUseNativeStorage,
  nativeFilePath,
  putNativeFile,
  removeNativeBookDir,
  removeNativeFile
} from './nativeStorage.ts';
import { getFile, putFile, removeBookDir, removeFile } from './opfs.ts';
import { canUseOPFS, isAndroid } from './platform.ts';
import {
  normalizeGDriveBookSource,
  normalizeOneDriveBookSource,
  normalizeRemoteBookSource,
  resolveGDriveAccount,
  resolveOneDriveAccount,
  resolveRemoteBookConfig,
  type AnyRemoteBookSource
} from './remoteBookSource.ts';
import { HomuraStore } from './storage.ts';
import { sanitizeFileSegment } from './utils.ts';
import { WebDavBooksClient } from './webdavBooks.ts';

export const REMOTE_OFFLINE_CHUNK_BYTES = 2 * 1024 * 1024;
export const REMOTE_OFFLINE_MAX_BYTES_DESKTOP = 2 * 1024 ** 3;
export const REMOTE_OFFLINE_MAX_BYTES_ANDROID = 512 * 1024 ** 2;

export function remoteOfflineMaxBytes(android = isAndroid): number {
  return android ? REMOTE_OFFLINE_MAX_BYTES_ANDROID : REMOTE_OFFLINE_MAX_BYTES_DESKTOP;
}

export interface RemoteOfflineProgress {
  loaded: number;
  total: number;
}

export interface DownloadRemoteBookOfflineOptions {
  signal?: AbortSignal;
  onProgress?: (progress: RemoteOfflineProgress) => void;
}

function makeAbortError(): DOMException {
  return new DOMException('下载已取消', 'AbortError');
}

function formatSizeCapError(maxBytes: number): Error {
  return new Error(
    maxBytes === REMOTE_OFFLINE_MAX_BYTES_ANDROID
      ? '远程书籍超过离线下载上限（512 MiB）'
      : '远程书籍超过离线下载上限（2 GiB）'
  );
}

function hasOpfsSupport(): boolean {
  return canUseOPFS || (typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function');
}

export async function downloadRemoteBookOffline(
  bookId: string,
  options: DownloadRemoteBookOfflineOptions = {}
): Promise<{ source: AnyRemoteBookSource; size: number }> {
  const { signal, onProgress } = options;
  if (signal?.aborted) throw makeAbortError();

  const rawSource = (await HomuraStore.getSource(bookId)) as BookSource | null;
  if (!rawSource || (rawSource.kind !== 'webdav' && rawSource.kind !== 'gdrive' && rawSource.kind !== 'onedrive')) {
    throw new Error('此书不是云端书籍，无法离线下载');
  }

  const remote: AnyRemoteBookSource = rawSource.kind === 'webdav'
    ? normalizeRemoteBookSource(rawSource)
    : rawSource.kind === 'gdrive'
      ? normalizeGDriveBookSource(rawSource)
      : normalizeOneDriveBookSource(rawSource);

  const maxBytes = remoteOfflineMaxBytes();
  if (typeof remote.size === 'number' && remote.size > maxBytes) {
    throw formatSizeCapError(maxBytes);
  }

  let closeClient: () => void = () => {};
  let writtenNativePath: string | null = null;
  let writtenOpfsPath: string | null = null;
  let committed = false;

  const onAbort = () => {
    closeClient();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let range: RangeSource;
    if (remote.kind === 'webdav') {
      const config = await resolveRemoteBookConfig(remote);
      const client = new WebDavBooksClient(config);
      closeClient = () => client.close();
      if (signal?.aborted) throw makeAbortError();
      range = await client.open({
        href: remote.href,
        name: remote.name,
        directory: false,
        size: remote.size ?? null,
        etag: null
      }, { cacheBookId: bookId });
    } else if (remote.kind === 'gdrive') {
      await resolveGDriveAccount(remote);
      const client = new GDriveBooksClient();
      closeClient = () => client.close();
      if (signal?.aborted) throw makeAbortError();
      range = await client.open({
        id: remote.fileId,
        name: remote.name,
        directory: false,
        size: remote.size ?? null
      }, { cacheBookId: bookId });
    } else {
      await resolveOneDriveAccount(remote);
      const client = new OneDriveBooksClient();
      closeClient = () => client.close();
      if (signal?.aborted) throw makeAbortError();
      range = await client.open({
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
      }, { cacheBookId: bookId });
    }

    const total = range.size;
    if (!Number.isSafeInteger(total) || total < 1) {
      throw new Error('远程书籍大小无效');
    }
    if (total > maxBytes) {
      throw formatSizeCapError(maxBytes);
    }

    const chunks: Uint8Array[] = [];
    let loaded = 0;
    onProgress?.({ loaded: 0, total });

    while (loaded < total) {
      if (signal?.aborted || range.closed) throw makeAbortError();
      const end = Math.min(total, loaded + REMOTE_OFFLINE_CHUNK_BYTES);
      const part = await range.read(loaded, end);
      if (signal?.aborted || range.closed) throw makeAbortError();
      if (part.byteLength !== end - loaded) {
        throw new Error('远端分片读取不完整，请重试');
      }
      chunks.push(part);
      loaded += part.byteLength;
      onProgress?.({ loaded, total });
    }

    if (signal?.aborted) throw makeAbortError();

    const safeName = sanitizeFileSegment(remote.name, { maxChars: 160, maxBytes: 200, fallback: 'book' });
    const blob = new Blob(chunks as BlobPart[]);
    if (blob.size !== total) {
      throw new Error(`离线文件大小不一致：${blob.size} / ${total}`);
    }

    if (canUseNativeStorage()) {
      const targetPath = nativeFilePath(bookId, `offline/${safeName}`);
      writtenNativePath = await putNativeFile(targetPath, blob);
    } else if (hasOpfsSupport()) {
      const targetPath = `${bookId}/offline/${safeName}`;
      writtenOpfsPath = await putFile(targetPath, blob);
      const saved = await getFile(writtenOpfsPath);
      if (saved.size !== total) {
        throw new Error(`OPFS 回读大小不一致：${saved.size} / ${total}`);
      }
    } else {
      throw new Error('当前环境不支持离线保存本地副本');
    }

    if (signal?.aborted) throw makeAbortError();

    const nextBase: BookSource = { ...remote };
    delete nextBase.offlineNativePath;
    delete nextBase.offlineOpfsPath;

    const updatedRaw: BookSource = {
      ...nextBase,
      size: total,
      ...(writtenNativePath ? { offlineNativePath: writtenNativePath } : {}),
      ...(writtenOpfsPath ? { offlineOpfsPath: writtenOpfsPath } : {}),
      offlineSize: total,
      offlineSavedAt: Date.now()
    };

    const source: AnyRemoteBookSource = updatedRaw.kind === 'webdav'
      ? normalizeRemoteBookSource(updatedRaw)
      : updatedRaw.kind === 'gdrive'
        ? normalizeGDriveBookSource(updatedRaw)
        : normalizeOneDriveBookSource(updatedRaw);

    committed = true;

    // 清理与新副本路径不同的旧离线文件，防止换存储层或改名后残留孤儿文件。
    const staleCleanups: Array<Promise<unknown>> = [];
    if (rawSource.offlineNativePath && rawSource.offlineNativePath !== writtenNativePath && canUseNativeStorage()) {
      staleCleanups.push(removeNativeFile(rawSource.offlineNativePath));
    }
    if (rawSource.offlineOpfsPath && rawSource.offlineOpfsPath !== writtenOpfsPath && hasOpfsSupport()) {
      staleCleanups.push(removeFile(rawSource.offlineOpfsPath));
    }
    if (staleCleanups.length) await Promise.allSettled(staleCleanups);

    return { source, size: total };
  } catch (error) {
    if (!committed) {
      const cleanups: Array<Promise<unknown>> = [];
      if (writtenNativePath) cleanups.push(removeNativeFile(writtenNativePath));
      if (writtenOpfsPath) cleanups.push(removeFile(writtenOpfsPath));
      if (cleanups.length) await Promise.allSettled(cleanups);
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    closeClient();
  }
}

export async function cleanupRemoteOfflineFiles(bookId: string, source?: BookSource | null): Promise<void> {
  const tasks: Array<Promise<unknown>> = [];
  if (canUseNativeStorage()) {
    if (source?.offlineNativePath) tasks.push(removeNativeFile(source.offlineNativePath));
    tasks.push(removeNativeBookDir(bookId));
  }
  if (hasOpfsSupport()) {
    if (source?.offlineOpfsPath) tasks.push(removeFile(source.offlineOpfsPath));
    tasks.push(removeBookDir(bookId));
  }
  if (tasks.length) await Promise.allSettled(tasks);
}
