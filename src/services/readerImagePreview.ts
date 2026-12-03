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

function hitInRect(rect: DOMRect, x: number, y: number) {
  return rect.width >= MIN_HIT_DIMENSION
    && rect.height >= MIN_HIT_DIMENSION
    && x >= rect.left
    && x <= rect.right
    && y >= rect.top
    && y <= rect.bottom;
}

function findImageInContainer(
  container: ParentNode,
  x: number,
  y: number,
  clipRect?: DOMRect
): ReaderImagePreviewTarget | null {
  const inClip = (rect: DOMRect) => !clipRect || (
    x >= clipRect.left && x <= clipRect.right && y >= clipRect.top && y <= clipRect.bottom
    && rect.left < clipRect.right && rect.right > clipRect.left
    && rect.top < clipRect.bottom && rect.bottom > clipRect.top
  );

  const images = container.querySelectorAll<HTMLImageElement>('img');
  for (let i = images.length - 1; i >= 0; i--) {
    const img = images[i];
    const src = (img.currentSrc || img.getAttribute('src') || '').trim();
    if (!src || !img.naturalWidth || !img.naturalHeight) continue;
    const rect = img.getBoundingClientRect();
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

/**
 * 翻页模式下单击图片是否应直接打开预览：
 * - 小说普通插图：任意位置单击即开；
 * - 小说全宽彩插（>= 78% 舞台宽度）：保留左右各 20% 窄边给翻页，中间 60% 单击即开；
 * - 漫画页：不抢单击（保留左右翻页与中间呼出顶栏），由双击触发预览。
 */
export function shouldOpenPreviewOnTap(
  target: ReaderImagePreviewTarget,
  x: number,
  stageLeft: number,
  stageWidth: number
): boolean {
  if (target.isMangaImage) return false;
  const rect = target.sourceEl?.getBoundingClientRect();
  if (!rect || stageWidth <= 0) return true;
  if (rect.width < stageWidth * 0.78) return true;
  const ratio = (x - stageLeft) / stageWidth;
  return ratio >= 0.2 && ratio <= 0.8;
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
