/* ============================================================================
   HOMURA · 阅读纸面快照与纹理缓存
   ----------------------------------------------------------------------------
   漫画页直接从已解码的 <img> 同步合成为离屏 Canvas；小说 / EPUB（含 Shadow DOM
   多栏精排）通过桌面 / Android 原生快照命令捕获单帧纸面，并维护最近页 LRU 缓存。
   ========================================================================== */

import { NativeErrorCode, canUseNativeBridge, invokeNativeCommand, normalizeNativeError } from './nativeRuntime.ts';
import { isAndroid } from './platform.ts';
import type { ReaderFolio } from './readerLayout.ts';

export interface PageSnapshotTexture {
  kind: 'rgba' | 'bitmap';
  data?: Uint8Array;
  image?: HTMLCanvasElement | HTMLImageElement | ImageBitmap;
  width: number;
  height: number;
  uvRect: [number, number, number, number];
  hasPageNumbers: boolean;
  release?: () => void;
}

export interface SnapshotPageNumbers {
  label: HTMLElement;
  folios: ReaderFolio[];
  total: number;
  showTotal: boolean;
}

export interface PageSnapshotCache {
  get(key: string): PageSnapshotTexture | undefined;
  set(key: string, snapshot: PageSnapshotTexture): void;
  has(key: string): boolean;
  delete(key: string): boolean;
  clear(): void;
  readonly size: number;
}

const SNAPSHOT_FEATURE = 'page-snapshot';
const RGBA_MAGIC = [0x52, 0x47, 0x42, 0x41] as const; // "RGBA"
const VIEWPORT_RGBA = 0x56; // "RGBV"
const CAPTURE_TIMEOUT_MS = 400;
const HARD_ERRORS: Set<string> = new Set([NativeErrorCode.SECURITY_LIMIT, NativeErrorCode.LIMIT_EXCEEDED]);
let nativeCaptureActive = false;

function mountSnapshotFolioOverride(
  stage: HTMLElement,
  override?: { paper: HTMLElement; info: SnapshotPageNumbers }
): { applied: boolean; cleanup: () => void } {
  const info = override?.info;
  const paper = override?.paper;
  if (!info || !paper || !info.folios.length) return { applied: false, cleanup: () => {} };

  const bounds = info.label.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return { applied: false, cleanup: () => {} };

  const stageBounds = stage.getBoundingClientRect();
  const fontFamily = document.defaultView?.getComputedStyle(info.label).fontFamily ?? '';
  const originalOpacity = info.label.style.opacity;
  const originalTransition = info.label.style.transition;

  const numberLayer = document.createElement('div');
  numberLayer.className = 'reader-turn-page-number';
  numberLayer.setAttribute('aria-hidden', 'true');
  Object.assign(numberLayer.style, {
    position: 'absolute',
    left: bounds.left - stageBounds.left + 'px',
    top: bounds.top - stageBounds.top + 'px',
    width: bounds.width + 'px',
    height: bounds.height + 'px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontFamily,
    whiteSpace: 'nowrap',
    pointerEvents: 'none'
  });
  for (const folio of info.folios) {
    const holder = document.createElement('div');
    holder.className = `md-reader-footer-folio is-${folio.position}`;
    holder.dataset.readerFolio = folio.position;
    const label = document.createElement('span');
    label.className = 'md-reader-footer-page-label';
    label.textContent = info.showTotal ? `${folio.pageNumber} / ${info.total}` : String(folio.pageNumber);
    holder.appendChild(label);
    numberLayer.appendChild(holder);
  }
  paper.appendChild(numberLayer);
  info.label.style.transition = 'none';
  info.label.style.opacity = '0';

  let cleaned = false;
  return {
    applied: true,
    cleanup: () => {
      if (cleaned) return;
      cleaned = true;
      numberLayer.remove();
      info.label.style.transition = 'none';
      info.label.style.opacity = originalOpacity;
      void info.label.offsetWidth;
      info.label.style.transition = originalTransition;
    }
  };
}

export function decodeRgbaSnapshotPacket(input: ArrayBuffer | Uint8Array) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 12) return null;
  const viewport = bytes[3] === VIEWPORT_RGBA;
  if (bytes[0] !== RGBA_MAGIC[0] || bytes[1] !== RGBA_MAGIC[1] || bytes[2] !== RGBA_MAGIC[2] || (!viewport && bytes[3] !== RGBA_MAGIC[3])) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(4, true);
  const height = view.getUint32(8, true);
  const expected = width * height * 4;
  if (!width || !height || width > 2560 || height > 2560 || bytes.byteLength !== 12 + expected) return null;
  return {
    width,
    height,
    viewport,
    data: bytes.subarray(12, 12 + expected)
  };
}

export function computeStageUvRect(
  bounds: { left: number; top: number; width: number; height: number },
  viewportWidth: number,
  viewportHeight: number
): [number, number, number, number] {
  if (viewportWidth <= 0 || viewportHeight <= 0 || bounds.width <= 0 || bounds.height <= 0) {
    return [0, 0, 1, 1];
  }
  const u0 = Math.max(0, Math.min(1, bounds.left / viewportWidth));
  const v0 = Math.max(0, Math.min(1, bounds.top / viewportHeight));
  const u1 = Math.max(u0, Math.min(1, (bounds.left + bounds.width) / viewportWidth));
  const v1 = Math.max(v0, Math.min(1, (bounds.top + bounds.height) / viewportHeight));
  if (u1 - u0 <= 0.001 || v1 - v0 <= 0.001) return [0, 0, 1, 1];
  return [u0, v0, u1, v1];
}

function nextAnimationFrame(): Promise<void> {
  return new Promise(resolve => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 16);
  });
}

function resolvePaperBackground(stage: HTMLElement): string {
  const style = document.defaultView?.getComputedStyle(stage);
  const paper = style?.getPropertyValue('--md-reader-paper').trim();
  if (paper) return paper;
  const surface = style?.getPropertyValue('--md-surface').trim();
  if (surface) return surface;
  const bg = style?.backgroundColor?.trim();
  if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') return bg;
  return '#ffffff';
}

function drawMangaImageContained(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  stageW: number,
  stageH: number,
  isDouble: boolean,
  align: 'center' | 'left' | 'right'
) {
  const boxW = isDouble ? stageW / 2 : stageW;
  const boxH = stageH;
  const boxX = isDouble && align === 'left' ? stageW / 2 : 0;
  const scale = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
  const drawW = img.naturalWidth * scale;
  const drawH = img.naturalHeight * scale;
  const drawX = align === 'right'
    ? boxX + (boxW - drawW)
    : align === 'left'
      ? boxX
      : boxX + (boxW - drawW) / 2;
  const drawY = (boxH - drawH) / 2;
  ctx.drawImage(img, drawX, drawY, drawW, drawH);
}

function drawFoliosOnCanvas(
  ctx: CanvasRenderingContext2D,
  stage: HTMLElement,
  stageW: number,
  stageH: number,
  pageNumbers: SnapshotPageNumbers
) {
  const label = pageNumbers.label;
  const stageBounds = stage.getBoundingClientRect();
  const labelBounds = label.getBoundingClientRect();
  if (!labelBounds.width || !labelBounds.height || !stageBounds.width || !stageBounds.height) return;

  const sampleSpan = label.querySelector<HTMLElement>('.md-reader-footer-page-label') ?? label;
  const view = document.defaultView;
  const sampleStyle = view?.getComputedStyle(sampleSpan);
  const stageStyle = view?.getComputedStyle(stage);
  const fontSize = sampleStyle?.fontSize || '11px';
  const fontWeight = sampleStyle?.fontWeight || '500';
  const fontFamily = sampleStyle?.fontFamily || view?.getComputedStyle(label).fontFamily || 'sans-serif';
  const color = sampleStyle?.color || stageStyle?.getPropertyValue('--md-reader-ink-faint').trim() || 'rgba(128,128,128,0.7)';

  const padX = parseFloat(stageStyle?.getPropertyValue('--reader-pad-x') || '') || 0;
  const pageWidth = parseFloat(stageStyle?.getPropertyValue('--reader-page-width') || '') || stageW * 0.5;
  const rowCenterY = labelBounds.top - stageBounds.top + labelBounds.height / 2 - 4;

  ctx.save();
  ctx.font = `${fontWeight} ${fontSize} ${fontFamily}`;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const folio of pageNumbers.folios) {
    const text = pageNumbers.showTotal ? `${folio.pageNumber} / ${pageNumbers.total}` : String(folio.pageNumber);
    const x = folio.position === 'left'
      ? padX + pageWidth / 2
      : folio.position === 'right'
        ? stageW - padX - pageWidth / 2
        : stageW / 2;
    const y = Math.max(8, Math.min(stageH - 8, rowCenterY));
    ctx.fillText(text, x, y);
  }
  ctx.restore();
}

export function captureMangaSnapshot(
  stage: HTMLElement,
  slotEl: HTMLElement,
  pageNumbers?: SnapshotPageNumbers
): PageSnapshotTexture | null {
  const stageW = Math.max(1, stage.clientWidth);
  const stageH = Math.max(1, stage.clientHeight);
  const imgs = Array.from(slotEl.querySelectorAll<HTMLImageElement>('img.manga-page-img'))
    .filter(img => {
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) return false;
      const wrapper = img.closest<HTMLElement>('.hidden');
      return !wrapper;
    });
  if (!imgs.length) return null;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const maxDim = isAndroid ? 1440 : 2048;
  const longest = Math.max(stageW * dpr, stageH * dpr);
  const scale = longest > maxDim ? (maxDim / longest) * dpr : dpr;
  const outW = Math.max(1, Math.round(stageW * scale));
  const outH = Math.max(1, Math.round(stageH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  try {
    ctx.save();
    ctx.scale(outW / stageW, outH / stageH);
    ctx.fillStyle = resolvePaperBackground(stage);
    ctx.fillRect(0, 0, stageW, stageH);

    const stageBounds = stage.getBoundingClientRect();
    const isDouble = imgs.length > 1;
    for (const img of imgs) {
      const rect = img.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && stageBounds.width > 0 && stageBounds.height > 0) {
        const dx = rect.left - stageBounds.left;
        const dy = rect.top - stageBounds.top;
        drawMangaImageInRect(ctx, img, dx, dy, rect.width, rect.height);
      } else {
        const align = img.classList.contains('object-right')
          ? 'right'
          : img.classList.contains('object-left')
            ? 'left'
            : 'center';
        drawMangaImageContained(ctx, img, stageW, stageH, isDouble, align);
      }
    }

    if (pageNumbers?.folios?.length) {
      drawFoliosOnCanvas(ctx, stage, stageW, stageH, pageNumbers);
    }
    ctx.restore();

    return {
      kind: 'bitmap',
      image: canvas,
      width: outW,
      height: outH,
      uvRect: [0, 0, 1, 1],
      hasPageNumbers: Boolean(pageNumbers?.folios?.length),
      release: () => { canvas.width = canvas.height = 0; }
    };
  } catch {
    return null;
  }
}

function drawMangaImageInRect(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number
) {
  const scale = Math.min(dw / img.naturalWidth, dh / img.naturalHeight);
  const renderW = img.naturalWidth * scale;
  const renderH = img.naturalHeight * scale;
  const x = img.classList.contains('object-right')
    ? dx + (dw - renderW)
    : img.classList.contains('object-left')
      ? dx
      : dx + (dw - renderW) / 2;
  const y = dy + (dh - renderH) / 2;
  ctx.drawImage(img, x, y, renderW, renderH);
}

function isElementVisuallyShown(el: Element | null): boolean {
  if (!el) return false;
  const style = document.defaultView?.getComputedStyle(el);
  if (!style) return false;
  return style.display !== 'none' && style.visibility !== 'hidden' && parseFloat(style.opacity || '1') > 0.01;
}

export function hasVisibleCaptureOverlays(stage: HTMLElement): boolean {
  const root = stage.closest('.reader-dismiss-layer') ?? document;
  if (root.querySelector('.md-reader-topbar') || root.querySelector('.md-reader-status')) return true;
  const header = stage.querySelector('.reader-running-header');
  if (header && !header.classList.contains('is-hidden') && isElementVisuallyShown(header)) return true;
  const arrows = root.querySelectorAll('.reader-page-arrow');
  for (const arrow of Array.from(arrows)) {
    if (isElementVisuallyShown(arrow)) return true;
  }
  const footer = stage.querySelector('.md-reader-footer');
  if (footer && isElementVisuallyShown(footer)) {
    const track = footer.querySelector('.md-reader-footer-track');
    if (track && !track.classList.contains('is-hidden')) return true;
    const history = footer.querySelector('.md-reader-footer-history');
    if (isElementVisuallyShown(history)) return true;
    const remaining = footer.querySelector('.md-reader-footer-remaining');
    if (isElementVisuallyShown(remaining)) return true;
  }
  return false;
}

async function decodeImageFromUrl(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  img.src = url;
  if (typeof img.decode === 'function') {
    await img.decode();
  } else {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('快照图片解码失败'));
    });
  }
  return img;
}

async function decodePngBuffer(buffer: ArrayBuffer): Promise<{
  image: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  release: () => void;
}> {
  const blob = new Blob([buffer], { type: 'image/png' });
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return {
      image: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => { try { bitmap.close(); } catch {} }
    };
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await decodeImageFromUrl(url);
    return {
      image: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => {}
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function captureNativeStageSnapshot(
  stage: HTMLElement,
  options: {
    maxDimension?: number;
    valid?: () => boolean;
    overridePageNumbers?: { paper: HTMLElement; info: SnapshotPageNumbers };
  } = {}
): Promise<PageSnapshotTexture | null> {
  const valid = () => options.valid?.() !== false
    && document.visibilityState !== 'hidden'
    && !document.querySelector('dialog[open], [data-reader-sheet-open], .reader-image-preview');
  if (!canUseNativeBridge() || nativeCaptureActive || !valid()) return null;
  const bounds = stage.getBoundingClientRect();
  const width = bounds.width || stage.clientWidth;
  const height = bounds.height || stage.clientHeight;
  if (width <= 0 || height <= 0) return null;

  const viewportW = window.innerWidth || width;
  const viewportH = window.innerHeight || height;
  const fullViewport = Math.abs(bounds.left) <= 1
    && Math.abs(bounds.top) <= 1
    && Math.abs(width - viewportW) <= 1.5
    && Math.abs(height - viewportH) <= 1.5;
  const maxDimension = options.maxDimension ?? (isAndroid ? 1440 : 2048);

  const folioOverride = mountSnapshotFolioOverride(stage, options.overridePageNumbers);
  const needsOverlayHide = folioOverride.applied || hasVisibleCaptureOverlays(stage);
  nativeCaptureActive = true;
  document.documentElement.classList.add('reader-curl-capturing');
  let expired = false;
  let requestStarted = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finishVisualOverride = () => {
    folioOverride.cleanup();
    document.documentElement.classList.remove('reader-curl-capturing');
  };
  const request = (async () => {
    if (needsOverlayHide) {
      await nextAnimationFrame();
      if (isAndroid) await nextAnimationFrame();
    }
    if (expired || !valid()) return null;
    requestStarted = true;
    if (isAndroid) {
      const result = await invokeNativeCommand('android-system-bars', 'captureSnapshot', {
        x: Math.max(0, bounds.left),
        y: Math.max(0, bounds.top),
        width,
        height,
        dpr: window.devicePixelRatio || 1,
        maxDimension
      }, { feature: SNAPSHOT_FEATURE }) as { jpegBase64?: string } | null;
      return typeof result?.jpegBase64 === 'string' ? result.jpegBase64 : null;
    }

    return await invokeNativeCommand(null, 'capture_page_snapshot', {
      args: {
        x: Math.max(0, bounds.left),
        y: Math.max(0, bounds.top),
        width,
        height,
        fullViewport,
        maxDimension,
        afterScreenUpdates: needsOverlayHide
      }
    }, { feature: SNAPSHOT_FEATURE }) as ArrayBuffer | Uint8Array | null;
  })();
  try {
    const raw = await Promise.race([
      request,
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), CAPTURE_TIMEOUT_MS); })
    ]);
    finishVisualOverride();
    if (!raw || !valid()) return null;
    if (typeof raw === 'string') {
      const img = await decodeImageFromUrl(`data:image/jpeg;base64,${raw}`);
      if (!valid()) return null;
      return {
        kind: 'bitmap',
        image: img,
        width: img.naturalWidth,
        height: img.naturalHeight,
        uvRect: [0, 0, 1, 1],
        hasPageNumbers: true,
        release: () => img.removeAttribute('src')
      };
    }

    const uvRect = fullViewport ? [0, 0, 1, 1] as [number, number, number, number] : computeStageUvRect(bounds, viewportW, viewportH);
    const packet = decodeRgbaSnapshotPacket(raw);
    if (packet) {
      return {
        kind: 'rgba',
        data: packet.data,
        width: packet.width,
        height: packet.height,
        uvRect: packet.viewport ? uvRect : [0, 0, 1, 1],
        hasPageNumbers: true
      };
    }

    const buffer = raw instanceof Uint8Array
      ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer
      : raw;
    const decoded = await decodePngBuffer(buffer);
    if (!valid()) {
      decoded.release();
      return null;
    }
    return {
      kind: 'bitmap',
      image: decoded.image,
      width: decoded.width,
      height: decoded.height,
      uvRect,
      hasPageNumbers: true,
      release: decoded.release
    };
  } catch (error) {
    const normalized = normalizeNativeError(error, { feature: SNAPSHOT_FEATURE });
    if (HARD_ERRORS.has(normalized.code)) throw normalized;
    return null;
  } finally {
    clearTimeout(timer);
    expired = true;
    finishVisualOverride();
    const releaseCapture = () => { nativeCaptureActive = false; };
    if (requestStarted) void request.then(releaseCapture, releaseCapture);
    else releaseCapture();
  }
}

export function createPageSnapshotCache(limit = 6): PageSnapshotCache {
  const maxEntries = Math.max(1, limit);
  const store = new Map<string, PageSnapshotTexture>();

  function releaseEntry(entry: PageSnapshotTexture | undefined) {
    try { entry?.release?.(); } catch {}
  }

  return {
    get(key: string) {
      const existing = store.get(key);
      if (!existing) return undefined;
      store.delete(key);
      store.set(key, existing);
      return existing;
    },
    set(key: string, snapshot: PageSnapshotTexture) {
      const previous = store.get(key);
      if (previous) {
        store.delete(key);
        if (previous !== snapshot) releaseEntry(previous);
      }
      store.set(key, snapshot);
      while (store.size > maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey === undefined) break;
        const oldest = store.get(oldestKey);
        store.delete(oldestKey);
        releaseEntry(oldest);
      }
    },
    has(key: string) {
      return store.has(key);
    },
    delete(key: string) {
      const existing = store.get(key);
      if (!existing) return false;
      store.delete(key);
      releaseEntry(existing);
      return true;
    },
    clear() {
      for (const entry of store.values()) {
        releaseEntry(entry);
      }
      store.clear();
    },
    get size() {
      return store.size;
    }
  };
}
