/* ============================================================================
   HOMURA · 阅读纸面快照与纹理缓存
   ----------------------------------------------------------------------------
   漫画页直接从已解码的 <img> 同步合成为离屏 Canvas；小说 / EPUB（含 Shadow DOM
   多栏精排）通过桌面 / Android 原生快照命令捕获单帧纸面，并维护最近页 LRU 缓存。
   ========================================================================== */

import { NativeErrorCode, canUseNativeBridge, invokeNativeCommand, normalizeNativeError } from './nativeRuntime.ts';
import { isAndroid } from './platform.ts';
import type { ReaderFolio } from './readerLayout.ts';
import type { BackgroundPaper } from './backgroundStorage.ts';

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

// WKWebView 没有 Canvas filter。降到每个标准差约一个像素，再沿两轴做高斯采样。
function blurredPaper(image: HTMLImageElement, width: number, height: number, blur: number,
  x: number, y: number, w: number, h: number) {
  const canvas = document.createElement('canvas');
  const temp = document.createElement('canvas');
  canvas.width = temp.width = Math.max(1, Math.round(width / blur));
  canvas.height = temp.height = Math.max(1, Math.round(height / blur));
  const source = canvas.getContext('2d');
  const pass = temp.getContext('2d');
  if (!source || !pass) throw new Error('背景模糊画布不可用');
  source.imageSmoothingQuality = 'high';
  source.save();
  source.scale(canvas.width / width, canvas.height / height);
  source.drawImage(image, x, y, w, h);
  source.restore();
  const weights = [1, 14, 62, 102, 62, 14, 1];
  pass.globalCompositeOperation = 'lighter';
  for (const [i, weight] of weights.entries()) {
    pass.globalAlpha = weight / 256;
    pass.drawImage(canvas, i - 3, 0);
  }
  source.clearRect(0, 0, canvas.width, canvas.height);
  source.globalCompositeOperation = 'lighter';
  for (const [i, weight] of weights.entries()) {
    source.globalAlpha = weight / 256;
    source.drawImage(temp, 0, i - 3);
  }
  temp.width = temp.height = 0;
  return canvas;
}

// 与静态背景层共用构图和实际可见度。以整张纸为坐标系，不能在每个擦除框内重新缩放。
function drawPaper(
  ctx: CanvasRenderingContext2D, stage: HTMLElement, width: number, height: number,
  scale: number, background?: BackgroundPaper
) {
  ctx.fillStyle = resolvePaperBackground(stage);
  ctx.fillRect(0, 0, width, height);
  if (!background?.visibility) return;
  const { image, fit, position, blur, visibility } = background;
  const ratio = (fit === 'contain' ? Math.min : Math.max)(width / image.naturalWidth, height / image.naturalHeight);
  const w = image.naturalWidth * ratio;
  const h = image.naturalHeight * ratio;
  ctx.save();
  ctx.globalAlpha = visibility / 100;
  const x = (width - w) / 2;
  const y = position === 'top' ? 0 : (height - h) / 2;
  if (blur && typeof ctx.filter !== 'string') {
    const canvas = blurredPaper(image, width, height, blur, x, y, w, h);
    ctx.drawImage(canvas, 0, 0, width, height);
    canvas.width = canvas.height = 0;
  } else {
    if (blur) ctx.filter = `blur(${blur * scale}px)`;
    ctx.drawImage(image, x, y, w, h);
  }
  ctx.restore();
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

  const gutter = parseFloat(stageStyle?.getPropertyValue('--reader-gutter') || '') || 0;
  const pageWidth = parseFloat(stageStyle?.getPropertyValue('--reader-page-width') || '') || stageW * 0.5;
  const sampleBounds = sampleSpan !== label ? sampleSpan.getBoundingClientRect() : null;
  const rowCenterY = sampleBounds && sampleBounds.height > 0
    ? sampleBounds.top - stageBounds.top + sampleBounds.height / 2
    : labelBounds.top - stageBounds.top + labelBounds.height / 2;

  ctx.save();
  ctx.font = `${fontWeight} ${fontSize} ${fontFamily}`;
  if ('letterSpacing' in ctx && sampleStyle?.letterSpacing && sampleStyle.letterSpacing !== 'normal') {
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = sampleStyle.letterSpacing;
  }
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  const metrics = typeof ctx.measureText === 'function' ? ctx.measureText('0') : null;
  const fontAscent = metrics?.fontBoundingBoxAscent;
  const fontDescent = metrics?.fontBoundingBoxDescent;
  const hasFontMetrics = typeof fontAscent === 'number' && typeof fontDescent === 'number'
    && Number.isFinite(fontAscent) && Number.isFinite(fontDescent)
    && (fontAscent > 0 || fontDescent > 0);
  ctx.textBaseline = hasFontMetrics ? 'alphabetic' : 'middle';
  const clampedCenterY = Math.max(8, Math.min(stageH - 8, rowCenterY));
  const y = hasFontMetrics ? clampedCenterY + (fontAscent - fontDescent) / 2 : clampedCenterY;
  for (const folio of pageNumbers.folios) {
    const text = pageNumbers.showTotal ? `${folio.pageNumber} / ${pageNumbers.total}` : String(folio.pageNumber);
    const x = folio.position === 'left'
      ? stageW / 2 - gutter / 2 - pageWidth / 2
      : folio.position === 'right'
        ? stageW / 2 + gutter / 2 + pageWidth / 2
        : stageW / 2;
    ctx.fillText(text, x, y);
  }
  ctx.restore();
}

export function captureMangaSnapshot(
  stage: HTMLElement,
  slotEl: HTMLElement,
  pageNumbers?: SnapshotPageNumbers,
  background?: BackgroundPaper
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
    drawPaper(ctx, stage, stageW, stageH, outW / stageW, background);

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
  if (root.querySelector('.md-reader-topbar')) return true;
  for (const toastEl of Array.from(document.querySelectorAll('.md-toast'))) {
    if (isElementVisuallyShown(toastEl)) return true;
  }
  const footnote = document.querySelector('.reader-footnote-popover');
  if (footnote && isElementVisuallyShown(footnote)) return true;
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

export interface StageRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const OVERLAY_ERASE_SELECTORS = [
  '.reader-page-arrow',
  '.reader-running-header',
  '.md-reader-topbar',
  '.md-reader-footer-bar',
  '.md-reader-footer-history',
  '.md-reader-footer-remaining',
  '.md-reader-footer-track',
  '.md-reader-footer-thumb',
  '.md-toast'
] as const;

function intersectStageRect(a: StageRect, b: StageRect): StageRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

function subtractStageRect(base: StageRect, cut: StageRect): StageRect[] {
  const overlap = intersectStageRect(base, cut);
  if (!overlap) return [base];
  const out: StageRect[] = [];
  if (overlap.top > base.top) {
    out.push({ left: base.left, top: base.top, right: base.right, bottom: overlap.top });
  }
  if (overlap.bottom < base.bottom) {
    out.push({ left: base.left, top: overlap.bottom, right: base.right, bottom: base.bottom });
  }
  if (overlap.left > base.left) {
    out.push({ left: base.left, top: overlap.top, right: overlap.left, bottom: overlap.bottom });
  }
  if (overlap.right < base.right) {
    out.push({ left: overlap.right, top: overlap.top, right: base.right, bottom: overlap.bottom });
  }
  return out;
}

function subtractStageRects(rects: StageRect[], cuts: StageRect[]): StageRect[] {
  if (!rects.length || !cuts.length) return rects;
  let current = rects;
  for (const cut of cuts) {
    const next: StageRect[] = [];
    for (const rect of current) {
      next.push(...subtractStageRect(rect, cut));
    }
    current = next;
    if (!current.length) break;
  }
  return current;
}

function toLocalStageRect(
  rect: { left: number; top: number; width: number; height: number },
  stageBounds: { left: number; top: number },
  stageW: number,
  stageH: number,
  pad = 0
): StageRect | null {
  if (!rect.width || !rect.height) return null;
  const left = Math.max(0, rect.left - stageBounds.left - pad);
  const top = Math.max(0, rect.top - stageBounds.top - pad);
  const right = Math.min(stageW, rect.left - stageBounds.left + rect.width + pad);
  const bottom = Math.min(stageH, rect.top - stageBounds.top + rect.height + pad);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

function collectVisibleContentRects(
  stage: HTMLElement,
  stageBounds: { left: number; top: number },
  stageW: number,
  stageH: number
): StageRect[] {
  const rects: StageRect[] = [];
  const layers = stage.querySelectorAll<HTMLElement>('.stage-buffer-layer');
  for (const layer of Array.from(layers)) {
    if (!isElementVisuallyShown(layer)) continue;
    const flows = layer.querySelectorAll<HTMLElement>('.reader-page-flow');
    for (const flow of Array.from(flows)) {
      const local = toLocalStageRect(flow.getBoundingClientRect(), stageBounds, stageW, stageH, 0);
      if (!local) continue;
      // 桌面书眉可能伸入章标题的上半行距，只保护实际标题文字及其下方的正文。
      const title = flow.querySelector('.reader-chapter:first-child > .reader-chapter-title');
      if (title?.firstChild) {
        const range = document.createRange();
        range.selectNodeContents(title);
        const text = range.getBoundingClientRect?.();
        if (text?.height) local.top = Math.max(local.top, text.top - stageBounds.top - 1);
      }
      rects.push(local);
    }
  }
  return rects;
}

export function collectOverlayEraseRects(
  stage: HTMLElement,
  stageBounds: { left: number; top: number },
  stageW: number,
  stageH: number,
  includeFooterPages = false
): { eraseRects: StageRect[]; contentRects: StageRect[] } {
  const root = stage.closest('.reader-dismiss-layer') ?? document;
  const rawRects: StageRect[] = [];

  for (const selector of OVERLAY_ERASE_SELECTORS) {
    const elements = selector === '.md-toast'
      ? document.querySelectorAll<HTMLElement>(selector)
      : root.querySelectorAll<HTMLElement>(selector);
    for (const el of Array.from(elements)) {
      if (selector === '.reader-running-header' && el.classList.contains('is-hidden')) continue;
      if (selector === '.md-reader-footer-track' && el.classList.contains('is-hidden')) continue;
      if (selector === '.md-reader-footer-bar' && el.classList.contains('is-hidden')) continue;
      if (!isElementVisuallyShown(el)) continue;
      const pad = selector === '.md-toast'
        ? 12
        : selector === '.md-reader-footer-thumb'
          ? 6
          : (selector === '.md-reader-topbar'
            || selector === '.reader-page-arrow'
            || selector === '.md-reader-footer-track'
            || selector === '.md-reader-footer-history'
            || selector === '.md-reader-footer-bar')
            ? 4
            : 3;
      const local = toLocalStageRect(el.getBoundingClientRect(), stageBounds, stageW, stageH, pad);
      if (local) rawRects.push(local);
    }
  }

  const bubbles = root.querySelectorAll<HTMLElement>('.md-reader-footer-bubble');
  for (const bubble of Array.from(bubbles)) {
    if (!isElementVisuallyShown(bubble)) continue;
    const local = toLocalStageRect(bubble.getBoundingClientRect(), stageBounds, stageW, stageH, 16);
    if (local) rawRects.push(local);
  }

  if (includeFooterPages) {
    const pagesEl = stage.querySelector<HTMLElement>('.md-reader-footer-pages');
    if (pagesEl && isElementVisuallyShown(pagesEl)) {
      const local = toLocalStageRect(pagesEl.getBoundingClientRect(), stageBounds, stageW, stageH, 3);
      if (local) rawRects.push(local);
    }
  }

  const contentRects = collectVisibleContentRects(stage, stageBounds, stageW, stageH);
  const eraseRects = subtractStageRects(rawRects, contentRects);
  return { eraseRects, contentRects };
}

function parseSimpleCssRgb(value: string): [number, number, number] | null {
  const trimmed = value.trim();
  const hex = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const raw = hex[1]!;
    if (raw.length === 3) {
      return [
        parseInt(raw[0]! + raw[0]!, 16),
        parseInt(raw[1]! + raw[1]!, 16),
        parseInt(raw[2]! + raw[2]!, 16)
      ];
    }
    return [
      parseInt(raw.slice(0, 2), 16),
      parseInt(raw.slice(2, 4), 16),
      parseInt(raw.slice(4, 6), 16)
    ];
  }
  const rgb = trimmed.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (rgb) {
    return [
      Math.max(0, Math.min(255, Math.round(Number(rgb[1])))),
      Math.max(0, Math.min(255, Math.round(Number(rgb[2])))),
      Math.max(0, Math.min(255, Math.round(Number(rgb[3]))))
    ];
  }
  return null;
}

function resolveFallbackPaperRgb(stage: HTMLElement): [number, number, number] {
  const css = resolvePaperBackground(stage);
  const parsed = parseSimpleCssRgb(css);
  if (parsed) return parsed;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const pixel = ctx.getImageData(0, 0, 1, 1).data;
      return [pixel[0]!, pixel[1]!, pixel[2]!];
    }
  } catch {}
  return [255, 255, 255];
}

function pointInAnyRect(x: number, y: number, rects: StageRect[]): boolean {
  for (const r of rects) {
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
  }
  return false;
}

function medianByte(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function samplePaperRgbFromRgba(
  data: Uint8Array,
  texW: number,
  texH: number,
  uvRect: [number, number, number, number],
  stageW: number,
  stageH: number,
  excludedRects: StageRect[],
  fallback: [number, number, number]
): [number, number, number] {
  const texX0 = uvRect[0] * texW;
  const texY0 = uvRect[1] * texH;
  const scaleX = ((uvRect[2] - uvRect[0]) * texW) / stageW;
  const scaleY = ((uvRect[3] - uvRect[1]) * texH) / stageH;

  const candidates: Array<[number, number]> = [
    [4, 4],
    [stageW - 4, 4],
    [stageW * 0.25, 4],
    [stageW * 0.75, 4],
    [4, stageH * 0.25],
    [stageW - 4, stageH * 0.25],
    [4, stageH * 0.75],
    [stageW - 4, stageH * 0.75],
    [stageW * 0.5, stageH * 0.5],
    [stageW * 0.25, stageH - 4],
    [stageW * 0.75, stageH - 4]
  ];

  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (const [cx, cy] of candidates) {
    if (cx < 0 || cy < 0 || cx >= stageW || cy >= stageH) continue;
    if (pointInAnyRect(cx, cy, excludedRects)) continue;
    const px = Math.max(0, Math.min(texW - 1, Math.floor(texX0 + cx * scaleX)));
    const py = Math.max(0, Math.min(texH - 1, Math.floor(texY0 + cy * scaleY)));
    const offset = (py * texW + px) * 4;
    if (data[offset + 3]! < 250) continue;
    rs.push(data[offset]!);
    gs.push(data[offset + 1]!);
    bs.push(data[offset + 2]!);
  }
  if (!rs.length) return fallback;
  return [medianByte(rs), medianByte(gs), medianByte(bs)];
}

function paintRgbaFolioOverride(
  data: Uint8Array,
  texW: number,
  texH: number,
  uvRect: [number, number, number, number],
  stage: HTMLElement,
  stageBounds: { left: number; top: number },
  stageW: number,
  stageH: number,
  info: SnapshotPageNumbers
) {
  if (!info.folios.length) return;
  const labelBounds = info.label.getBoundingClientRect();
  if (!labelBounds.width || !labelBounds.height) return;

  const texX0 = uvRect[0] * texW;
  const texY0 = uvRect[1] * texH;
  const scaleX = ((uvRect[2] - uvRect[0]) * texW) / stageW;
  const scaleY = ((uvRect[3] - uvRect[1]) * texH) / stageH;

  const bandCssTop = Math.max(0, labelBounds.top - stageBounds.top - 6);
  const bandCssBottom = Math.min(stageH, labelBounds.top - stageBounds.top + labelBounds.height + 6);
  const py0 = Math.max(0, Math.floor(texY0 + bandCssTop * scaleY));
  const py1 = Math.min(texH, Math.ceil(texY0 + bandCssBottom * scaleY));
  const px0 = Math.max(0, Math.floor(texX0));
  const px1 = Math.min(texW, Math.ceil(texX0 + stageW * scaleX));
  const bandW = px1 - px0;
  const bandH = py1 - py0;
  if (bandW <= 0 || bandH <= 0) return;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = bandW;
    canvas.height = bandH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const band = ctx.createImageData(bandW, bandH);
    for (let row = 0; row < bandH; row++) {
      const start = ((py0 + row) * texW + px0) * 4;
      band.data.set(data.subarray(start, start + bandW * 4), row * bandW * 4);
    }
    ctx.putImageData(band, 0, 0);
    ctx.save();
    ctx.translate(texX0 - px0, texY0 - py0);
    ctx.scale(scaleX, scaleY);
    drawFoliosOnCanvas(ctx, stage, stageW, stageH, info);
    ctx.restore();

    const bandData = ctx.getImageData(0, 0, bandW, bandH).data;
    for (let row = 0; row < bandH; row++) {
      const dstOffset = ((py0 + row) * texW + px0) * 4;
      const srcOffset = row * bandW * 4;
      data.set(bandData.subarray(srcOffset, srcOffset + bandW * 4), dstOffset);
    }
    canvas.width = canvas.height = 0;
  } catch {}
}

export function cleanRgbaSnapshot(
  data: Uint8Array,
  texW: number,
  texH: number,
  uvRect: [number, number, number, number],
  stage: HTMLElement,
  stageBounds: { left: number; top: number },
  stageW: number,
  stageH: number,
  eraseRects: StageRect[],
  contentRects: StageRect[],
  overridePageNumbers?: SnapshotPageNumbers,
  background?: BackgroundPaper
) {
  if (!eraseRects.length && !overridePageNumbers) return;
  const paperRgb = background ? null : samplePaperRgbFromRgba(
    data,
    texW,
    texH,
    uvRect,
    stageW,
    stageH,
    eraseRects.concat(contentRects),
    resolveFallbackPaperRgb(stage)
  );
  const texX0 = uvRect[0] * texW;
  const texY0 = uvRect[1] * texH;
  const scaleX = ((uvRect[2] - uvRect[0]) * texW) / stageW;
  const scaleY = ((uvRect[3] - uvRect[1]) * texH) / stageH;

  let paper: CanvasRenderingContext2D | null = null;
  if (background && eraseRects.length) {
    const canvas = document.createElement('canvas');
    canvas.width = texW;
    canvas.height = texH;
    paper = canvas.getContext('2d', { willReadFrequently: true });
    if (!paper) throw new Error('背景快照画布不可用');
    paper.translate(texX0, texY0);
    paper.scale(scaleX, scaleY);
    drawPaper(paper, stage, stageW, stageH, scaleX, background);
  }

  for (const rect of eraseRects) {
    const x0 = Math.max(0, Math.floor(texX0 + rect.left * scaleX));
    const y0 = Math.max(0, Math.floor(texY0 + rect.top * scaleY));
    const x1 = Math.min(texW, Math.ceil(texX0 + rect.right * scaleX));
    const y1 = Math.min(texH, Math.ceil(texY0 + rect.bottom * scaleY));
    if (x1 <= x0 || y1 <= y0) continue;
    if (paper) {
      const patch = paper.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      const stride = (x1 - x0) * 4;
      for (let y = y0; y < y1; y++) {
        const start = (y - y0) * stride;
        data.set(patch.subarray(start, start + stride), (y * texW + x0) * 4);
      }
      continue;
    }
    if (!paperRgb) continue;
    const [r, g, b] = paperRgb;
    for (let y = y0; y < y1; y++) {
      let offset = (y * texW + x0) * 4;
      const end = (y * texW + x1) * 4;
      while (offset < end) {
        data[offset] = r;
        data[offset + 1] = g;
        data[offset + 2] = b;
        data[offset + 3] = 255;
        offset += 4;
      }
    }
  }

  if (paper) paper.canvas.width = paper.canvas.height = 0;
  if (overridePageNumbers) {
    paintRgbaFolioOverride(data, texW, texH, uvRect, stage, stageBounds, stageW, stageH, overridePageNumbers);
  }
}

export function cleanBitmapSnapshot(
  image: HTMLImageElement | ImageBitmap,
  texW: number,
  texH: number,
  uvRect: [number, number, number, number],
  stage: HTMLElement,
  stageW: number,
  stageH: number,
  eraseRects: StageRect[],
  overridePageNumbers?: SnapshotPageNumbers,
  background?: BackgroundPaper
): { image: HTMLCanvasElement; release: () => void } | null {
  if (!eraseRects.length && !overridePageNumbers) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = texW;
    canvas.height = texH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, texW, texH);

    const texX0 = uvRect[0] * texW;
    const texY0 = uvRect[1] * texH;
    const scaleX = ((uvRect[2] - uvRect[0]) * texW) / stageW;
    const scaleY = ((uvRect[3] - uvRect[1]) * texH) / stageH;

    ctx.save();
    ctx.translate(texX0, texY0);
    ctx.scale(scaleX, scaleY);
    if (background && eraseRects.length) {
      ctx.save();
      ctx.beginPath();
      for (const rect of eraseRects) {
        ctx.rect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top);
      }
      ctx.clip();
      drawPaper(ctx, stage, stageW, stageH, scaleX, background);
      ctx.restore();
    } else {
      ctx.fillStyle = resolvePaperBackground(stage);
      for (const rect of eraseRects) {
        ctx.fillRect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top);
      }
    }
    if (overridePageNumbers?.folios?.length) {
      drawFoliosOnCanvas(ctx, stage, stageW, stageH, overridePageNumbers);
    }
    ctx.restore();

    return {
      image: canvas,
      release: () => { canvas.width = canvas.height = 0; }
    };
  } catch {
    return null;
  }
}

function nextPaintFrame(): Promise<void> {
  return new Promise(resolve => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 16);
  });
}

export async function captureNativeStageSnapshot(
  stage: HTMLElement,
  options: {
    maxDimension?: number;
    valid?: () => boolean;
    waitForPaint?: boolean;
    background?: BackgroundPaper;
    overridePageNumbers?: { paper: HTMLElement; info: SnapshotPageNumbers };
  } = {}
): Promise<PageSnapshotTexture | null> {
  const valid = () => options.valid?.() !== false
    && document.visibilityState !== 'hidden'
    && !document.querySelector('dialog[open], [data-reader-sheet-open], .reader-image-preview, .reader-footnote-popover');
  if (!canUseNativeBridge() || nativeCaptureActive || !valid()) return null;
  // 关闭背景后配置已清空，但离场图层仍可能出现在原生截屏里。
  if (stage.querySelector('.custom-background-fade-enter-active, .custom-background-fade-leave-active')) return null;
  if (options.background && stage.querySelector('.custom-background')?.getAnimations?.({ subtree: true }).length) return null;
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

  // 直接从当前合成帧截屏，不在屏幕上隐藏任何浮动 UI（避免整页 UI 闪烁），
  // 捕获完成后在离屏纹理中把浮动 UI 矩形还原为纸面并按需重绘旧页页码。
  const overrideInfo = options.overridePageNumbers?.info;
  const { eraseRects, contentRects } = collectOverlayEraseRects(stage, bounds, width, height, Boolean(overrideInfo));

  nativeCaptureActive = true;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const request = (async () => {
    if (options.waitForPaint) {
      await nextPaintFrame();
      if (isAndroid) await nextPaintFrame();
      if (expired || !valid()) return null;
    }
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
        afterScreenUpdates: false
      }
    }, { feature: SNAPSHOT_FEATURE }) as ArrayBuffer | Uint8Array | null;
  })();
  try {
    const raw = await Promise.race([
      request,
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), CAPTURE_TIMEOUT_MS); })
    ]);
    if (!raw || !valid()) return null;
    if (typeof raw === 'string') {
      const img = await decodeImageFromUrl(`data:image/jpeg;base64,${raw}`);
      if (!valid()) return null;
      const uvRect: [number, number, number, number] = [0, 0, 1, 1];
      const cleaned = cleanBitmapSnapshot(
        img,
        img.naturalWidth,
        img.naturalHeight,
        uvRect,
        stage,
        width,
        height,
        eraseRects,
        overrideInfo,
        options.background
      );
      if (cleaned) {
        img.removeAttribute('src');
        return {
          kind: 'bitmap',
          image: cleaned.image,
          width: cleaned.image.width,
          height: cleaned.image.height,
          uvRect,
          hasPageNumbers: true,
          release: cleaned.release
        };
      }
      return {
        kind: 'bitmap',
        image: img,
        width: img.naturalWidth,
        height: img.naturalHeight,
        uvRect,
        hasPageNumbers: true,
        release: () => img.removeAttribute('src')
      };
    }

    const uvRect = fullViewport ? [0, 0, 1, 1] as [number, number, number, number] : computeStageUvRect(bounds, viewportW, viewportH);
    const packet = decodeRgbaSnapshotPacket(raw);
    if (packet) {
      const effectiveUv: [number, number, number, number] = packet.viewport ? uvRect : [0, 0, 1, 1];
      cleanRgbaSnapshot(
        packet.data,
        packet.width,
        packet.height,
        effectiveUv,
        stage,
        bounds,
        width,
        height,
        eraseRects,
        contentRects,
        overrideInfo,
        options.background
      );
      return {
        kind: 'rgba',
        data: packet.data,
        width: packet.width,
        height: packet.height,
        uvRect: effectiveUv,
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
    const cleaned = cleanBitmapSnapshot(
      decoded.image,
      decoded.width,
      decoded.height,
      uvRect,
      stage,
      width,
      height,
      eraseRects,
      overrideInfo,
      options.background
    );
    if (cleaned) {
      decoded.release();
      return {
        kind: 'bitmap',
        image: cleaned.image,
        width: cleaned.image.width,
        height: cleaned.image.height,
        uvRect,
        hasPageNumbers: true,
        release: cleaned.release
      };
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
    const releaseCapture = () => { nativeCaptureActive = false; };
    void request.then(releaseCapture, releaseCapture);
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
