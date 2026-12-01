/* ============================================================================
   HOMURA · OPFS 原始文件存储
   ----------------------------------------------------------------------------
   OPFS 可用的平台把原文件写进 Origin Private File System，只回存一个相对路径；
   Android WebView 无法稳定跨进程恢复 OPFS，由 restore.js 直接走 IndexedDB Blob。
   路径形如：<bookId>/<fileName> 或 <bookId>/<序号>/<fileName>。
   任一环境不支持 OPFS 时由调用方回落到 IndexedDB Blob。
   ========================================================================== */

import { sanitizeFileSegment, sanitizePathSegmentChars } from './utils.ts';

const ROOT_DIR = 'homura-sources';

function safeSegment(name: unknown) {
  return sanitizeFileSegment(name, { maxChars: 120, maxBytes: 200 });
}

function directorySegment(name: string) {
  return sanitizePathSegmentChars(sanitizePathSegmentChars(name).slice(0, 120));
}

function splitPath(path: unknown) {
  return String(path || '').split('/').filter(Boolean);
}

async function getRoot(create: boolean) {
  if (!navigator.storage || typeof navigator.storage.getDirectory !== 'function') {
    throw new Error('OPFS 不可用');
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(ROOT_DIR, { create });
}

async function resolveExistingParent(segments: string[]) {
  const root = await getRoot(false);
  let dir = root;
  for (const segment of segments) {
    dir = await dir.getDirectoryHandle(directorySegment(segment));
  }
  return dir;
}

// 逐级创建目录，最后一级当作文件名写盘
async function resolveParent(segments: string[]) {
  const root = await getRoot(true);
  let dir = root;
  for (const segment of segments) {
    dir = await dir.getDirectoryHandle(directorySegment(segment), { create: true });
  }
  return dir;
}

export async function putFile(path: unknown, blob: Blob) {
  const segments = splitPath(path);
  if (segments.length < 2) throw new Error('OPFS 路径无效');
  const fileName = safeSegment(segments.pop());
  const dir = await resolveParent(segments);
  const handle = await dir.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
  return [...segments, fileName].join('/');
}

export async function getFile(path: unknown) {
  const segments = splitPath(path);
  if (segments.length < 2) throw new Error('OPFS 路径无效');
  const fileName = sanitizePathSegmentChars(segments.pop());
  const dir = await resolveExistingParent(segments);
  const handle = await dir.getFileHandle(fileName);
  return handle.getFile();
}

export async function removeFile(path: unknown) {
  try {
    const segments = splitPath(path);
    if (segments.length < 2) return;
    const fileName = sanitizePathSegmentChars(segments.pop());
    const dir = await resolveExistingParent(segments);
    await dir.removeEntry(fileName);
  } catch (err) {}
}

export async function removeBookDir(bookId: string | null | undefined) {
  if (!bookId) return;
  try {
    const root = await getRoot(false);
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
