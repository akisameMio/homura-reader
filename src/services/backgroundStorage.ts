/* ============================================================================
   HOMURA · 本机自定义背景
   修订号区分原生文件与浏览器 Blob，配置只引用已经提交的修订。
   ========================================================================== */

import { bytesToBase64, canUseNativeBridge, invokeNativeCommand, runNativeWithFallback } from './nativeRuntime.ts';
import { isAndroid } from './platform.ts';

export type BackgroundTarget = 'home' | 'reader';
export interface BackgroundConfig {
  enabled: boolean;
  assetId: string | null;
  opacity: number;
  blur: number;
  fit: 'cover' | 'contain';
  position: 'center' | 'top';
  nightDim: boolean;
  novelOnly?: boolean;
}

export interface BackgroundPaper {
  image: HTMLImageElement;
  fit: BackgroundConfig['fit'];
  position: BackgroundConfig['position'];
  blur: number;
  visibility: number;
}

const ASSET_ID = /^(web|native)-[a-f0-9]{32}$/;
export const BACKGROUND_KEY = 'homura_custom_bg_v1';

export function normalizeBackground(target: BackgroundTarget, value: unknown): BackgroundConfig {
  const raw = (value ?? {}) as Partial<BackgroundConfig>;
  const assetId = typeof raw.assetId === 'string' && ASSET_ID.test(raw.assetId) ? raw.assetId : null;
  const bounded = (n: unknown, max: number, fallback: number) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : fallback;
  return {
    enabled: !!assetId && raw.enabled === true,
    assetId,
    opacity: bounded(raw.opacity, 100, target === 'home' ? 20 : 12),
    blur: bounded(raw.blur, 20, 0),
    fit: raw.fit === 'contain' ? 'contain' : 'cover',
    position: raw.position === 'top' ? 'top' : 'center',
    nightDim: raw.nightDim !== false,
    ...(target === 'reader' ? { novelOnly: raw.novelOnly !== false } : {})
  };
}

export function readBackgrounds() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(BACKGROUND_KEY) || '{}'); } catch {}
  return {
    home: normalizeBackground('home', saved?.home),
    reader: normalizeBackground('reader', saved?.reader)
  };
}

export function backgroundSize(width: number, height: number, android = isAndroid) {
  const scale = Math.min(1, (android ? 1920 : 2560) / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

async function encodeWebp(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.85));
  if (blob?.type === 'image/webp') return blob;
  // 部分 WebKit 会静默导出 PNG。编码器仅在此时加载，结束后释放 WASM 堆。
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const worker = new Worker(new URL('./backgroundEncoder.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Blob>((resolve, reject) => {
      worker.onerror = reject;
      worker.onmessage = ({ data }) => data instanceof ArrayBuffer
        ? resolve(new Blob([data], { type: 'image/webp' })) : reject(new Error('背景编码失败'));
      worker.postMessage(pixels, [pixels.data.buffer]);
    });
  } finally {
    worker.terminate();
  }
}

export async function compressBackground(file: File) {
  const url = URL.createObjectURL(file);
  const source = new Image();
  const canvas = document.createElement('canvas');
  let bitmap: ImageBitmap | undefined;
  try {
    source.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      source.onload = () => resolve();
      source.onerror = reject;
      source.src = url;
    });
    const { naturalWidth: w, naturalHeight: h } = source;
    if (!w || !h || w * h > 128_000_000) throw new Error('背景尺寸无效或过大');
    const { width, height } = backgroundSize(w, h);
    if (width < w && typeof createImageBitmap === 'function') {
      source.removeAttribute('src');
      bitmap = await createImageBitmap(file, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
    }
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('背景画布不可用');
    ctx.drawImage(bitmap ?? source, 0, 0, width, height);
    bitmap?.close();
    bitmap = undefined;
    source.removeAttribute('src');
    return await encodeWebp(canvas, ctx);
  } finally {
    bitmap?.close();
    canvas.width = canvas.height = 0;
    source.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

function webAsset(id: string, action: 'get' | 'put' | 'delete', blob?: Blob) {
  return new Promise<Blob | undefined>((resolve, reject) => {
    const open = indexedDB.open('homura_backgrounds', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('images');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('images', action === 'get' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('images');
        const request = action === 'put' ? store.put(blob, id) : store[action](id);
        tx.oncomplete = () => resolve(action === 'get' ? request.result : undefined);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export async function saveBackground(blob: Blob): Promise<string> {
  const revision = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
  const webId = 'web-' + revision;
  const nativeId = 'native-' + revision;
  const saveWeb = async () => {
    await webAsset(webId, 'put', blob);
    return webId;
  };
  if (!canUseNativeBridge()) return saveWeb();
  // Android IPC 只支持 JSON。仅写入时传输已压缩图片，读取始终走 asset 协议。
  const webp = bytesToBase64(await blob.arrayBuffer());
  const result = await runNativeWithFallback({
    feature: 'backgrounds', command: 'save_background', args: { assetId: nativeId, webp },
    fallback: saveWeb
  });
  return result === webId ? webId : nativeId;
}

export async function deleteBackground(assetId: string) {
  if (!ASSET_ID.test(assetId)) throw new Error('背景标识无效');
  if (assetId.startsWith('web-')) await webAsset(assetId, 'delete');
  else await invokeNativeCommand(null, 'delete_background', { assetId });
}

async function loadBackground(assetId: string) {
  if (!ASSET_ID.test(assetId)) throw new Error('背景标识无效');
  if (assetId.startsWith('web-')) {
    const blob = await webAsset(assetId, 'get');
    if (!(blob instanceof Blob)) throw new Error('背景图片不存在');
    return URL.createObjectURL(blob);
  }
  const path = await invokeNativeCommand(null, 'resolve_background', { assetId });
  return window.__TAURI__!.core!.convertFileSrc(path);
}

// 预览和书架、两个分页缓冲槽共用一个解码结果，最后一个使用者离开才回收。
const images = new Map<string, { users: number; ready: Promise<HTMLImageElement> }>();

async function decodeBackground(assetId: string) {
  const url = await loadBackground(assetId);
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.src = url;
  try {
    await image.decode();
    return image;
  } catch (error) {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    throw error;
  }
}

export function acquireBackground(id: string) {
  const entry = images.get(id) ?? { users: 0, ready: decodeBackground(id) };
  images.set(id, entry);
  entry.users++;
  return {
    ready: entry.ready,
    release() {
      if (--entry.users) return;
      images.delete(id);
      void entry.ready.then(image => {
        if (image.src.startsWith('blob:')) URL.revokeObjectURL(image.src);
      }, () => {});
    }
  };
}
