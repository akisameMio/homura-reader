/* ============================================================================
   HOMURA · 自定义封面
   ----------------------------------------------------------------------------
   验证并缩小本地图片，封面单独存入元数据，不修改书本原文件。
   ========================================================================== */

import { HomuraStore } from './storage.ts';
import type { BookMetadata } from '../types.ts';

export function hasCustomBookCover(book: BookMetadata) {
  return book.hasCustomCover === true || !!book.customCoverBlob;
}

export function hasStoredBookCover(book: BookMetadata) {
  return hasCustomBookCover(book) || book.hasCover === true || !!book.coverBlob;
}

interface CoverRequest {
  id: string;
  visible: number;
  priority: boolean;
  started: boolean;
}

const covers = new Map<string, string | null>();
const requests = new Map<string, CoverRequest>();
const listeners = new Set<(id: string, url: string | null | undefined) => void>();
const retained = new Map<string, { count: number; retired: boolean }>();
const MAX_COVER_READS = 4;
let activeReads = 0;
let coverDrainQueued = false;

function publishCover(id: string, blob: Blob | null) {
  const url = blob ? URL.createObjectURL(blob) : null;
  const previous = covers.get(id);
  covers.set(id, url);
  for (const listener of listeners) listener(id, url);
  retireBookCover(previous);
}

function drainCoverRequests() {
  coverDrainQueued = false;
  while (activeReads < MAX_COVER_READS) {
    let next: CoverRequest | undefined;
    for (const request of requests.values()) {
      if (request.started) continue;
      next ??= request;
      if (request.priority) {
        next = request;
        break;
      }
    }
    if (!next) return;
    const request = next;
    request.started = true;
    activeReads++;
    void HomuraStore.readBookCovers(request.id).then(result => {
      if (requests.get(request.id) !== request) return;
      publishCover(request.id, result?.customCoverBlob || result?.coverBlob || null);
    }).catch(error => {
      if (requests.get(request.id) === request) console.warn('[HOMURA] 读取书本封面失败', error);
    }).finally(() => {
      if (requests.get(request.id) === request) requests.delete(request.id);
      activeReads--;
      scheduleCoverDrain();
    });
  }
}

function scheduleCoverDrain() {
  if (coverDrainQueued || activeReads >= MAX_COVER_READS || !requests.size) return;
  coverDrainQueued = true;
  queueMicrotask(drainCoverRequests);
}

function queueBookCover(book: BookMetadata, priority: boolean) {
  if (book.cover || !hasStoredBookCover(book) || covers.has(book.id)) return;
  let request = requests.get(book.id);
  if (!request) {
    request = { id: book.id, visible: 0, priority: false, started: false };
    requests.set(book.id, request);
  }
  request.priority ||= priority;
  scheduleCoverDrain();
  return request;
}

export function requestBookCover(book: BookMetadata) {
  queueBookCover(book, true);
}

export function requestVisibleBookCover(book: BookMetadata) {
  const request = queueBookCover(book, false);
  if (!request) return;
  request.visible++;
  return () => {
    request.visible--;
    if (!request.visible && !request.started && !request.priority && requests.get(book.id) === request) {
      requests.delete(book.id);
    }
  };
}

export function subscribeBookCovers(listener: (id: string, url: string | null | undefined) => void) {
  listeners.add(listener);
  covers.forEach((url, id) => listener(id, url));
  return () => { listeners.delete(listener); };
}

export function hasPendingBookCovers() {
  return activeReads > 0 || requests.size > 0;
}

export function replaceBookCover(id: string, blob: Blob | null, visible: boolean) {
  const wasRequested = requests.delete(id);
  if (visible || wasRequested || covers.has(id)) publishCover(id, blob);
}

export function forgetBookCover(id: string) {
  requests.delete(id);
  const previous = covers.get(id);
  if (covers.delete(id)) {
    for (const listener of listeners) listener(id, undefined);
  }
  retireBookCover(previous);
}

export function forgetBookCovers() {
  requests.clear();
  covers.forEach((_, id) => forgetBookCover(id));
}

export function retainBookCover(url: string | null | undefined): () => void {
  if (!url?.startsWith('blob:')) return () => {};
  let lease = retained.get(url);
  if (!lease) {
    lease = { count: 0, retired: false };
    retained.set(url, lease);
  }
  lease.count++;
  return () => {
    if (--lease.count > 0) return;
    retained.delete(url);
    if (lease.retired) retireBookCover(url);
  };
}

export function retireBookCover(url: string | null | undefined) {
  if (!url?.startsWith('blob:')) return;
  // 等待 Vue 提交已更新的 src，并允许同一帧开始的封面动效持有旧 URL。
  setTimeout(() => {
    const lease = retained.get(url);
    if (lease) lease.retired = true;
    else URL.revokeObjectURL(url);
  }, 0);
}

export async function prepareBookCover(file: File) {
  if (!file || !/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(file.name)) throw new Error('请选择 PNG、JPG、WebP、GIF、AVIF 或 BMP 图片');
  if (file.size > 20 * 1024 * 1024) throw new Error('封面图片请小于 20 MB');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法处理这张图片')), 'image/webp', 0.9));
  } catch (err) {
    throw new Error('无法读取这张图片，请换一张有效的图片');
  } finally {
    URL.revokeObjectURL(url);
  }
}
