/* ============================================================================
   HOMURA · 封面缩略图 OffscreenCanvas 核心
   ----------------------------------------------------------------------------
   纯 OffscreenCanvas + createImageBitmap 实现，供 thumb.worker 线程调用，
   不依赖 DOM（document），避免阻塞主线程界面渲染。
   ========================================================================== */

import type { ImageEncodeInput, ImageEncodeOutput } from './workerProtocol.ts';

export const COVER_MAX_EDGE = 480;
export const WEBP_QUALITY = 0.84;

export async function renderCoverThumbnailOffscreen(
  blob: Blob,
  maxEdge = COVER_MAX_EDGE
): Promise<{ changed: boolean; blob: Blob | null }> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('OffscreenCanvas thumbnail rendering unavailable');
  }
  // JSZip 解出的图片 Blob 常常没有 MIME type，交给 createImageBitmap 按内容判断。
  if (!blob || typeof blob.size !== 'number' || (blob.type && !String(blob.type).startsWith('image/'))) {
    return { changed: false, blob: null };
  }

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const width = bitmap.width || 0;
    const height = bitmap.height || 0;
    if (!width || !height) {
      return { changed: false, blob: null };
    }

    const scale = Math.min(1, maxEdge / Math.max(width, height));
    if (scale >= 1) {
      return { changed: false, blob: null };
    }

    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));
    const canvas = new OffscreenCanvas(targetWidth, targetHeight);
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) {
      throw new Error('2D context unavailable');
    }

    context.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
    const thumbnail = await canvas.convertToBlob({ type: 'image/webp', quality: WEBP_QUALITY });
    if (!thumbnail || thumbnail.size >= blob.size * 0.92) {
      return { changed: false, blob: null };
    }

    return { changed: true, blob: thumbnail };
  } finally {
    bitmap?.close?.();
  }
}

export async function encodeImageBitmapOffscreen({
  bitmap,
  mimeType,
  quality
}: ImageEncodeInput): Promise<ImageEncodeOutput> {
  try {
    if (typeof OffscreenCanvas === 'undefined') {
      throw new Error('OffscreenCanvas bitmap encoding unavailable');
    }
    const width = bitmap?.width || 0;
    const height = bitmap?.height || 0;
    if (!width || !height) {
      throw new Error('页面位图尺寸无效');
    }
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { alpha: mimeType !== 'image/jpeg' });
    if (!context) {
      throw new Error('2D context unavailable');
    }
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: mimeType, quality });
    if (!blob) {
      throw new Error('页面位图生成失败');
    }
    return blob;
  } finally {
    bitmap?.close?.();
  }
}
