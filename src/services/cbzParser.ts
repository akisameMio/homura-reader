/* ============================================================================
   HOMURA · 漫画压缩包解析
   ----------------------------------------------------------------------------
   CBZ / ZIP 优先使用原生会话按需解页；原生不可用或普通失败时再回退 JSZip。
   安全限制与资源超限错误不会触发回退。
   ========================================================================== */

import JSZip from 'jszip';
import type { Book } from '../types.ts';
import { openRemoteZip } from './remoteZip.ts';
import { canUseComputeWorker } from './computeWorkerClient.ts';
import {
  archiveFallbackSizeError,
  canUseNativeArchive,
  clearNativeArchiveBookCache,
  closeNativeArchive,
  openNativeArchive,
  readNativePageBlob,
  shouldFallbackNativeArchive
} from './nativeArchive.ts';

const IMAGE_ENTRY = /\.(jpg|jpeg|jfif|png|webp|gif|avif|bmp)$/i;
// 非原生环境下超过 64 MiB 的压缩包优先走按需中央目录读取，避免 JSZip 整包载入触发 OOM；
// 计算 Worker 可用时把阈值降到 2 MiB，按页把解压与 CRC 校验卸载到后台线程。
const LARGE_BLOB_ZIP_THRESHOLD_BYTES = 64 * 1024 * 1024;
const WORKER_BLOB_ZIP_THRESHOLD_BYTES = 2 * 1024 * 1024;

// macOS 打包残留不是页面，提前剔掉免得白读内存。
function isJunkArchivePath(path: string) {
  return path
    .split(/[\\/]/)
    .some(segment => segment === '__MACOSX' || segment === '.DS_Store' || segment.startsWith('._'));
}

interface CbzOptions {
  id?: string;
  name?: string;
  nativePath?: string;
  archiveSize?: number;
  staged?: boolean;
  loadFallbackFile?: () => Promise<Blob | null>;
  [key: string]: unknown;
}

interface NativeArchiveEntry {
  path?: string;
  width?: number;
  height?: number;
}

function makeCbzId() {
  return `cbz_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

// 原生快速路径：压缩包只打开一次，页面按需解出到 AppCache。
export async function parseCbzNativeArchive(nativePath: string, options: CbzOptions = {}) {
  if (!canUseNativeArchive() || !nativePath) return null;
  const archiveId = options.id || makeCbzId();
  const name = options.name || 'book.cbz';
  let coverUrl: string | null = null;

  try {
    const archive = await openNativeArchive(archiveId, nativePath) as {
      entries?: NativeArchiveEntry[];
    } | null;
    const entries = archive?.entries || [];
    if (!entries.length) throw new Error('压缩包内未找到图片');

    const first = await readNativePageBlob(archiveId, 0);
    coverUrl = URL.createObjectURL(first.blob);
    const pageItems = entries.map((entry, index) => ({
      nativeArchiveId: archiveId,
      nativeArchivePath: nativePath,
      nativeArchiveMode: 'pages',
      nativeIndex: index,
      imageWidth: entry.width || 0,
      imageHeight: entry.height || 0,
      url: index === 0 ? coverUrl : null
    }));

    return {
      id: archiveId,
      type: 'manga',
      format: 'cbz',
      title: name.replace(/\.(cbz|zip)$/i, ''),
      cover: coverUrl,
      coverBlob: first.blob,
      coverNative: entries[0]?.path
        ? { archivePath: nativePath, entryPath: entries[0].path }
        : null,
      pageItems,
      pageCount: pageItems.length,
      nativeArchiveId: archiveId,
      nativeArchivePath: nativePath,
      nativeArchiveMode: 'pages',
      nativeArchiveStaged: !!options.staged
    } as unknown as Book;
  } catch (err) {
    if (coverUrl?.startsWith('blob:')) URL.revokeObjectURL(coverUrl);
    await closeNativeArchive(archiveId).catch(() => {});
    await clearNativeArchiveBookCache(archiveId).catch(() => {});
    throw err;
  }
}

export async function parseCbzFileLazy(file: File | null | undefined, options: CbzOptions = {}) {
  const id = options.id || makeCbzId();
  const name = options.name || file?.name || 'book.cbz';
  const archiveSize = Math.max(file?.size || 0, options.archiveSize || 0);

  if (options.nativePath && canUseNativeArchive()) {
    try {
      return await parseCbzNativeArchive(options.nativePath, {
        ...options,
        id,
        name
      });
    } catch (err) {
      if (!shouldFallbackNativeArchive(err)) throw err;
      const sizeError = archiveFallbackSizeError(archiveSize, true, err);
      if (sizeError) throw sizeError;
      console.warn('[HOMURA] 原生压缩包解析失败，回退 JSZip', err);
    }
  }
  const sizeError = archiveFallbackSizeError(archiveSize, !!options.nativePath || !!options.loadFallbackFile);
  if (sizeError) throw sizeError;
  const fallbackFile = typeof options.loadFallbackFile === 'function'
    ? await options.loadFallbackFile()
    : file;
  if (!fallbackFile) return null;

  const chunkedThreshold = canUseComputeWorker()
    ? WORKER_BLOB_ZIP_THRESHOLD_BYTES
    : LARGE_BLOB_ZIP_THRESHOLD_BYTES;

  // 浏览器或非原生回退打开大体积 CBZ/ZIP 时，先走 Blob.slice 分块中央目录读取，不整包喂给 JSZip。
  if (typeof fallbackFile.size === 'number'
    && fallbackFile.size > chunkedThreshold
    && typeof fallbackFile.slice === 'function') {
    try {
      const size = fallbackFile.size;
      const zip = await openRemoteZip({
        size,
        async read(start: number, end: number) {
          const safeStart = Math.max(0, start);
          const safeEnd = Math.min(size, end);
          if (safeStart >= safeEnd) return new Uint8Array(0);
          return new Uint8Array(await fallbackFile.slice(safeStart, safeEnd).arrayBuffer());
        }
      });
      const imgEntries = zip.entries
        .filter(entry => !entry.dir && IMAGE_ENTRY.test(entry.name) && !isJunkArchivePath(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      if (imgEntries.length === 0) throw new Error('压缩包内未找到图片');
      const firstBlob = await imgEntries[0].async('blob');
      const firstUrl = URL.createObjectURL(firstBlob);
      const pageItems = imgEntries.map((entry, idx) => ({
        zipEntry: entry,
        url: idx === 0 ? firstUrl : null
      }));
      return {
        id,
        type: 'manga',
        format: 'cbz',
        title: name.replace(/\.(cbz|zip)$/i, ''),
        cover: firstUrl,
        coverBlob: firstBlob,
        pageItems,
        pageCount: pageItems.length,
        zipContent: zip,
        nativeArchiveStaged: !!options.staged
      } as unknown as Book;
    } catch (err) {
      if (fallbackFile.size > 256 * 1024 * 1024) {
        console.error('[HOMURA] 大体积压缩包分块读取失败，跳过 JSZip 整包回退', err);
        return null;
      }
      console.warn('[HOMURA] 压缩包分块读取失败，回退 JSZip', err);
    }
  }

  try {
    const zip = new JSZip();
    const zipContent = await zip.loadAsync(fallbackFile);
    const imgEntries: { name: string; entry: { async(type: 'blob'): Promise<Blob> } }[] = [];

    zipContent.forEach((relPath, entry) => {
      if (!entry.dir && IMAGE_ENTRY.test(relPath) && !isJunkArchivePath(relPath)) {
        imgEntries.push({ name: relPath, entry });
      }
    });

    imgEntries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    if (imgEntries.length === 0) throw new Error('压缩包内未找到图片');

    const firstBlob = await imgEntries[0].entry.async('blob');
    const firstUrl = URL.createObjectURL(firstBlob);

    const pageItems = imgEntries.map((item, idx) => ({
      zipEntry: item.entry,
      url: idx === 0 ? firstUrl : null
    }));

    return {
      id,
      type: 'manga',
      format: 'cbz',
      title: name.replace(/\.(cbz|zip)$/i, ''),
      cover: firstUrl,
      coverBlob: firstBlob,
      pageItems,
      pageCount: pageItems.length,
      nativeArchiveStaged: !!options.staged
    } as unknown as Book;
  } catch (err) {
    console.error(err);
    return null;
  }
}
