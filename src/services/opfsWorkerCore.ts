/* ============================================================================
   HOMURA · OPFS 写入核心
   ----------------------------------------------------------------------------
   Worker 与主线程共用路径处理和写入，写入流关闭后才替换目标文件。
   ========================================================================== */

import { sanitizeFileSegment, sanitizePathSegmentChars } from './utils.ts';

export const ROOT_DIR = 'homura-sources';
export const OPFS_WRITABLE_UNAVAILABLE = 'OPFS_WRITABLE_UNAVAILABLE';

export function safeSegment(name: unknown): string {
  return sanitizeFileSegment(name, { maxChars: 120, maxBytes: 200 });
}

export function directorySegment(name: string): string {
  return sanitizePathSegmentChars(sanitizePathSegmentChars(name).slice(0, 120));
}

export function splitPath(path: unknown): string[] {
  return String(path || '').split('/').filter(Boolean);
}

export async function getOpfsRoot(create: boolean): Promise<FileSystemDirectoryHandle> {
  if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') {
    throw new Error(OPFS_WRITABLE_UNAVAILABLE);
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(ROOT_DIR, { create });
}

// 按需逐级解析或创建目录，最后一级留作文件名
export async function resolveOpfsParent(
  segments: string[],
  create: boolean
): Promise<FileSystemDirectoryHandle> {
  const root = await getOpfsRoot(create);
  let dir = root;
  for (const segment of segments) {
    dir = await dir.getDirectoryHandle(directorySegment(segment), { create });
  }
  return dir;
}

export async function putFileWithWritable(path: unknown, blob: Blob): Promise<string> {
  const segments = splitPath(path);
  if (segments.length < 2) throw new Error('OPFS 路径无效');
  const fileName = safeSegment(segments.pop());
  const dir = await resolveOpfsParent(segments, true);
  const handle = await dir.getFileHandle(fileName, { create: true });
  if (typeof handle.createWritable !== 'function') {
    throw new Error(OPFS_WRITABLE_UNAVAILABLE);
  }
  const writable = await handle.createWritable();
  try {
    await writable.write(blob);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }

  return [...segments, fileName].join('/');
}
