/* ============================================================================
   HOMURA · OPFS 原始文件存储
   ----------------------------------------------------------------------------
   OPFS 可用的平台把原文件写进 Origin Private File System，只回存一个相对路径；
   Android WebView 无法稳定跨进程恢复 OPFS，由 restore.js 直接走 IndexedDB Blob。
   路径形如：<bookId>/<fileName> 或 <bookId>/<序号>/<fileName>。
   任一环境不支持 OPFS 时由调用方回落到 IndexedDB Blob。
   ========================================================================== */

import { canUseComputeWorker, isWorkerInfraError, runComputeTask } from './computeWorkerClient.ts';
import {
  OPFS_WRITABLE_UNAVAILABLE,
  ROOT_DIR,
  directorySegment,
  getOpfsRoot,
  resolveOpfsParent,
  putFileWithWritable,
  splitPath
} from './opfsWorkerCore.ts';
import { sanitizePathSegmentChars } from './utils.ts';

export async function putFile(path: unknown, blob: Blob) {
  const segments = splitPath(path);
  if (segments.length < 2) throw new Error('OPFS 路径无效');

  if (canUseComputeWorker()) {
    try {
      return await runComputeTask('opfsPutFile', { path: String(path), blob });
    } catch (err) {
      const isUnavailable = err instanceof Error && err.message === OPFS_WRITABLE_UNAVAILABLE;
      if (!isWorkerInfraError(err) && !isUnavailable) {
        throw err;
      }
    }
  }

  return putFileWithWritable(path, blob);
}

export async function getFile(path: unknown) {
  const segments = splitPath(path);
  if (segments.length < 2) throw new Error('OPFS 路径无效');
  const fileName = sanitizePathSegmentChars(segments.pop());
  const dir = await resolveOpfsParent(segments, false);
  const handle = await dir.getFileHandle(fileName);
  return handle.getFile();
}

export async function removeFile(path: unknown) {
  try {
    const segments = splitPath(path);
    if (segments.length < 2) return;
    const fileName = sanitizePathSegmentChars(segments.pop());
    const dir = await resolveOpfsParent(segments, false);
    await dir.removeEntry(fileName);
  } catch (err) {}
}

export async function removeBookDir(bookId: string | null | undefined) {
  if (!bookId) return;
  try {
    const root = await getOpfsRoot(false);
    await root.removeEntry(directorySegment(bookId), { recursive: true });
  } catch (err) {}
}

export async function clearAll() {
  try {
    if (!navigator.storage || typeof navigator.storage.getDirectory !== 'function') return;
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(ROOT_DIR, { recursive: true });
  } catch (err) {}
}
