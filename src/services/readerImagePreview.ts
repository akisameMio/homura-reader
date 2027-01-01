/* ============================================================================
   HOMURA · 安卓阅读页图片预览几何与命中检测
   ----------------------------------------------------------------------------
   纯函数模块：负责从阅读画布（翻页舞台 / 条漫长卷）中识别被点中的图片或 SVG
   插图，计算 iOS 风格 shared-element 飞入/退回变换、双指缩放边界与下滑关闭判定。
   ========================================================================== */

export interface ReaderPreviewPointer {
  id: number;
  x: number;
  y: number;
}

export interface ReaderImagePreviewTarget {
  src: string;
  alt?: string;
  sourceEl: HTMLElement | null;
  naturalWidth: number;
  naturalHeight: number;
  isMangaImage?: boolean;
  openingPointers?: readonly ReaderPreviewPointer[];
}

export interface PreviewRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const MIN_HIT_DIMENSION = 24;

function extractSvgImageHref(node: Element) {
  return (
    node.getAttribute('href')
    || node.getAttribute('xlink:href')
    || ''
  ).trim();
}

function hitInRect(rect: PreviewRect, x: number, y: number) {
  return rect.width >= MIN_HIT_DIMENSION
    && rect.height >= MIN_HIT_DIMENSION
    && x >= rect.left
    && x <= rect.left + rect.width
    && y >= rect.top
    && y <= rect.top + rect.height;
}

function parseObjectPositionAxis(
  token: string | undefined,
  extraSpace: number,
  axis: 'x' | 'y'
): number {
  if (!token || token === 'center') return extraSpace * 0.5;
  if ((axis === 'x' && token === 'left') || (axis === 'y' && token === 'top')) return 0;
  if ((axis === 'x' && token === 'right') || (axis === 'y' && token === 'bottom')) return extraSpace;
  if (token.endsWith('%')) {
    const pct = Number.parseFloat(token);
    if (Number.isFinite(pct)) return extraSpace * (pct / 100);
  }
  if (token.endsWith('px')) {
    const px = Number.parseFloat(token);
    if (Number.isFinite(px)) return px;
  }
  return extraSpace * 0.5;
}

function resolveObjectFitAndPosition(img: HTMLImageElement) {
  let fit = '';
  let position = '';
  if (typeof getComputedStyle === 'function') {
    try {
      const style = getComputedStyle(img);
      fit = (style.objectFit || '').trim().toLowerCase();
      position = (style.objectPosition || '').trim().toLowerCase();
    } catch {}
  }
  if (!fit && (img.classList.contains('object-contain') || img.classList.contains('manga-page-img'))) {
    fit = 'contain';
  }
  if (!position) {
    const posX = img.classList.contains('object-left')
      ? 'left'
      : img.classList.contains('object-right')
        ? 'right'
        : 'center';
    const posY = img.classList.contains('object-top')
      ? 'top'
      : img.classList.contains('object-bottom')
        ? 'bottom'
        : 'center';
    position = `${posX} ${posY}`;
  }
  return { fit, position };
}

/**
 * 计算图片元素在屏幕上的真实可见画面矩形：
 * 对 object-fit: contain / scale-down 扣除留白并结合 object-position 定位，
 * 确保命中热区与 shared-element 动画落点严格贴合实际纸面像素。
 */
export function computeRenderedImageRect(
  img: HTMLImageElement,
  box?: PreviewRect | DOMRect
): PreviewRect {
  const rect = box ?? img.getBoundingClientRect();
  const base: PreviewRect = {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height
  };
  if (base.width <= 0 || base.height <= 0 || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return base;
  }
  const { fit, position } = resolveObjectFitAndPosition(img);
  if (fit !== 'contain' && fit !== 'scale-down') {
    return base;
  }
  const containScale = Math.min(base.width / img.naturalWidth, base.height / img.naturalHeight);
  const scale = fit === 'scale-down' ? Math.min(1, containScale) : containScale;
  const width = img.naturalWidth * scale;
  const height = img.naturalHeight * scale;
  const tokens = position.split(/\s+/).filter(Boolean);
  const offsetX = parseObjectPositionAxis(tokens[0], base.width - width, 'x');
  const offsetY = parseObjectPositionAxis(tokens[1] ?? tokens[0], base.height - height, 'y');
  return {
    left: base.left + offsetX,
    top: base.top + offsetY,
    width,
    height
  };
}

function findImageInContainer(
  container: ParentNode,
  x: number,
  y: number,
  clipRect?: DOMRect
): ReaderImagePreviewTarget | null {
  const inClip = (rect: PreviewRect) => !clipRect || (
    x >= clipRect.left && x <= clipRect.right && y >= clipRect.top && y <= clipRect.bottom
    && rect.left < clipRect.right && (rect.left + rect.width) > clipRect.left
    && rect.top < clipRect.bottom && (rect.top + rect.height) > clipRect.top
  );

  const images = container.querySelectorAll<HTMLImageElement>('img');
  for (let i = images.length - 1; i >= 0; i--) {
    const img = images[i];
    const src = (img.currentSrc || img.getAttribute('src') || '').trim();
    if (!src || !img.naturalWidth || !img.naturalHeight) continue;
    const rect = computeRenderedImageRect(img);
    if (!hitInRect(rect, x, y) || !inClip(rect)) continue;
    return {
      src,
      alt: img.alt || undefined,
      sourceEl: img,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      isMangaImage: img.classList.contains('manga-page-img')
    };
  }

  const svgImages = container.querySelectorAll('svg image');
  for (let i = svgImages.length - 1; i >= 0; i--) {
    const node = svgImages[i];
    const src = extractSvgImageHref(node);
    if (!src) continue;
    const rect = node.getBoundingClientRect();
    if (!hitInRect(rect, x, y) || !inClip(rect)) continue;
    const width = Number(node.getAttribute('width')) || Math.round(rect.width);
    const height = Number(node.getAttribute('height')) || Math.round(rect.height);
    return {
      src,
      sourceEl: node as unknown as HTMLElement,
      naturalWidth: Math.max(1, width),
      naturalHeight: Math.max(1, height),
      isMangaImage: false
    };
  }
  return null;
}

/** 穿透手势层与 Shadow DOM，查找阅读容器内位于屏幕坐标 (x, y) 处的有效图片或 SVG 插图。 */
export function readerImageAtPoint(
  root: HTMLElement | null | undefined,
  x: number,
  y: number
): ReaderImagePreviewTarget | null {
  if (!root) return null;
  const direct = findImageInContainer(root, x, y);
  if (direct) return direct;

  for (const host of root.querySelectorAll<HTMLElement>('.epub-shadow-host, .epub-column-host')) {
    const shadow = host.shadowRoot;
    if (!shadow) continue;
    const clipEl = shadow.querySelector<HTMLElement>('.epub-viewport') || host;
    const clipRect = clipEl.getBoundingClientRect();
    if (x < clipRect.left || x > clipRect.right || y < clipRect.top || y > clipRect.bottom) continue;
    const hit = findImageInContainer(shadow, x, y, clipRect);
    if (hit) return hit;
  }
  return null;
}

export interface TapPreviewBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

const MANGA_TOP_CHROME_RATIO = 0.15;

export type ReaderPreviewGesture = 'tap' | 'double-click' | 'long-press';

/** 安卓长按判定时长与允许的抖动位移上限。 */
export const PREVIEW_LONG_PRESS_MS = 500;
export const PREVIEW_LONG_PRESS_SLOP = 10;

/**
 * 预览触发方式按书籍类型与指针来源区分：
 * - 漫画类书籍：桌面鼠标双击、安卓触屏长按；
 * - 小说插图、非安卓触屏（如 iPad）与其余输入保持单击/轻点。
 */
export function resolvePreviewGesture(options: {
  mangaBook: boolean;
  pointerType: string;
  isAndroid: boolean;
}): ReaderPreviewGesture {
  if (!options.mangaBook) return 'tap';
  if (options.pointerType === 'mouse') return 'double-click';
  if (options.isAndroid && options.pointerType === 'touch') return 'long-press';
  return 'tap';
}

/**
 * 点击 / 双击 / 长按位置是否落在图片预览热区（小说插图与漫画统一几何口径）：
 * - 翻页模式小说普通插图（< 78% 舞台宽度）：任意位置即开；
 * - 翻页模式小说宽幅/整页插图（>= 78% 舞台宽度）：保留左右各 20% 窄边给翻页，中间 60% 即开；
 * - 翻页模式漫画页：保留左右各 20% 窄边给翻页、顶部 15% 区域给唤出顶栏，其余中间区域即开；
 * - 纵向滚动/条漫模式：小说插图任意位置即开，漫画页保留顶部 15% 区域给唤出顶栏，其余区域即开。
 */
export function shouldOpenPreviewOnTap(
  target: ReaderImagePreviewTarget,
  x: number,
  y: number,
  bounds: TapPreviewBounds,
  options: { vertical?: boolean } = {}
): boolean {
  const { vertical = false } = options;
  if (bounds.width <= 0 || bounds.height <= 0) return true;

  if (target.isMangaImage) {
    const ratioY = (y - bounds.top) / bounds.height;
    if (ratioY < MANGA_TOP_CHROME_RATIO) return false;
    if (vertical) return true;
    const ratioX = (x - bounds.left) / bounds.width;
    return ratioX >= 0.2 && ratioX <= 0.8;
  }

  if (vertical) return true;
  const sourceEl = target.sourceEl;
  const rect = sourceEl
    ? ('naturalWidth' in sourceEl
      ? computeRenderedImageRect(sourceEl as HTMLImageElement)
      : sourceEl.getBoundingClientRect())
    : null;
  if (!rect) return true;
  if (rect.width < bounds.width * 0.78) return true;
  const ratioX = (x - bounds.left) / bounds.width;
  return ratioX >= 0.2 && ratioX <= 0.8;
}

/** 计算图片在全屏视口中按 object-contain 居中适配后的目标矩形。 */
export function computeFittedRect(
  viewportW: number,
  viewportH: number,
  naturalW: number,
  naturalH: number
): PreviewRect {
  const vw = Math.max(1, viewportW);
  const vh = Math.max(1, viewportH);
  const nw = Math.max(1, naturalW);
  const nh = Math.max(1, naturalH);
  const scale = Math.min(vw / nw, vh / nh);
  const width = nw * scale;
  const height = nh * scale;
  return {
    left: (vw - width) / 2,
    top: (vh - height) / 2,
    width,
    height
  };
}

/** 计算旋转 90° 整数倍后的有效视口适配尺寸与基础缩放倍率。 */
export function computeRotatedFit(
  viewportW: number,
  viewportH: number,
  naturalW: number,
  naturalH: number,
  fitted: PreviewRect,
  rotationSteps: number
) {
  const quarterTurned = Math.abs(rotationSteps) % 2 === 1;
  if (!quarterTurned) {
    return {
      width: fitted.width,
      height: fitted.height,
      fitScale: 1
    };
  }
  const rotated = computeFittedRect(viewportW, viewportH, naturalH, naturalW);
  return {
    width: rotated.width,
    height: rotated.height,
    fitScale: rotated.width / Math.max(1, fitted.height)
  };
}

/** 计算从目标居中态变换到源图矩形所需的平移与缩放（iOS shared-element 进出场）。 */
export function computeSourceTransform(sourceRect: PreviewRect, fittedRect: PreviewRect) {
  const fittedCx = fittedRect.left + fittedRect.width / 2;
  const fittedCy = fittedRect.top + fittedRect.height / 2;
  const sourceCx = sourceRect.left + sourceRect.width / 2;
  const sourceCy = sourceRect.top + sourceRect.height / 2;
  const scaleX = sourceRect.width / Math.max(1, fittedRect.width);
  const scaleY = sourceRect.height / Math.max(1, fittedRect.height);
  const scale = Math.max(0.05, Math.min(scaleX, scaleY));
  return {
    tx: sourceCx - fittedCx,
    ty: sourceCy - fittedCy,
    scale
  };
}

/** 放大状态下的平移边界夹紧：超出视口才允许平移，未超出则居中锁定在 0。 */
export function clampPreviewPan(
  tx: number,
  ty: number,
  scale: number,
  fittedW: number,
  fittedH: number,
  viewportW: number,
  viewportH: number
) {
  const maxX = Math.max(0, (fittedW * scale - viewportW) / 2);
  const maxY = Math.max(0, (fittedH * scale - viewportH) / 2);
  return {
    tx: Math.min(maxX, Math.max(-maxX, tx)) || 0,
    ty: Math.min(maxY, Math.max(-maxY, ty)) || 0,
    maxX,
    maxY
  };
}

/** 越界橡皮筋阻尼：在合法区间内 1:1 跟随，超出后按指数阻力衰减。 */
export function rubberBandRange(value: number, min: number, max: number, limit = 120) {
  if (value < min) {
    const over = min - value;
    return min - (limit * over) / (over + limit);
  }
  if (value > max) {
    const over = value - max;
    return max + (limit * over) / (over + limit);
  }
  return value;
}

/** 下滑关闭阈值：下滑位移或向下的瞬时甩手速度达标即关闭。 */
export function shouldDismissImagePreview(dy: number, vy: number, viewportH: number) {
  if (dy <= 0) return false;
  const threshold = Math.max(90, viewportH * 0.16);
  return dy >= threshold || (dy >= 28 && vy >= 0.55);
}
