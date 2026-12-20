/* ============================================================================
   HOMURA · 书架 → 阅读器共享封面
   ========================================================================== */

import {
  createSpringLinearEasing,
  evalLinearStops,
  parseLinearEasing,
  prefersReducedMotion,
  supportsLinearEasing
} from './spring.ts';
import { isAndroid } from './platform.ts';

export const READER_FLIGHT_SPRING = { stiffness: 140, damping: 1, epsilon: 0.01, samples: 32 } as const;
export const READER_OPEN_SPRING = { stiffness: 155, damping: 1, epsilon: 0.01, samples: 32 } as const;
export const READER_CLOSE_SPRING = { stiffness: 260, damping: 1, epsilon: 0.01, samples: 32 } as const;
const READER_FLIGHT_CURVE = createSpringLinearEasing(READER_FLIGHT_SPRING);
const READER_OPEN_CURVE = createSpringLinearEasing(READER_OPEN_SPRING);
const READER_CLOSE_CURVE = createSpringLinearEasing(READER_CLOSE_SPRING);

export const READER_FLIGHT_DURATION = READER_FLIGHT_CURVE.duration;
export const READER_OPEN_DURATION = READER_OPEN_CURVE.duration;
export const READER_CLOSE_DURATION = READER_CLOSE_CURVE.duration;
export const READER_FLIGHT_EASE = READER_FLIGHT_CURVE.easing;
export const READER_OPEN_EASE = READER_OPEN_CURVE.easing;
export const READER_CLOSE_EASE = READER_CLOSE_CURVE.easing;
export const READER_OPEN_EASE_FALLBACK = 'cubic-bezier(0.27, 0.68, 0.42, 1)';
export const READER_CLOSE_EASE_FALLBACK = 'cubic-bezier(0.35, 0.12, 0.45, 1)';
const EXIT_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)';
export const READER_BACKDROP_ENTER_MS = 140;
export const READER_ERROR_SETTLE_MS = 220;
export const READER_OPEN_SPRINT_MS = 105;
export const READER_OPEN_FAST_MS = 80;
export const READER_OPEN_CLEAR_MS = 108;
export const READER_FLIGHT_FAST_SETTLE_MS = 280;
const ERROR_COVER_EXIT_MS = 180;
const ERROR_SURFACE_ENTER_MS = 240;
const ERROR_SURFACE_DELAY_MS = 70;
const OPEN_WATCHDOG_MS = 1500;
const FULL_CLIP = 'inset(0px round 0px)';

function evalCubicBezier(t: number, x1: number, y1: number, x2: number, y2: number) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  let s = t;
  for (let i = 0; i < 6; i++) {
    const dx = (3 * ax * s + 2 * bx) * s + cx;
    if (Math.abs(dx) < 1e-6) break;
    const x = ((ax * s + bx) * s + cx) * s;
    s = Math.min(1, Math.max(0, s - (x - t) / dx));
  }
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  return ((ay * s + by) * s + cy) * s;
}

// 解析求解 READER_OPEN_EASE_FALLBACK (0.27, 0.68, 0.42, 1)，用于降级时的反缩放关键帧与无回流位置估算。
function evalOpenEaseFallback(t: number) {
  return evalCubicBezier(t, 0.27, 0.68, 0.42, 1);
}

function resolveEasingEvaluator(easing: string) {
  const trimmed = easing.trim();
  if (trimmed === 'linear') return (t: number) => Math.max(0, Math.min(1, t));
  if (trimmed.startsWith('linear(')) {
    const stops = parseLinearEasing(trimmed);
    if (stops) return (t: number) => evalLinearStops(stops, Math.max(0, Math.min(1, t)));
  }
  const match = /^cubic-bezier\(\s*([\d.+-]+)\s*,\s*([\d.+-]+)\s*,\s*([\d.+-]+)\s*,\s*([\d.+-]+)\s*\)$/i.exec(trimmed);
  if (!match) return evalOpenEaseFallback;
  const [, x1, y1, x2, y2] = match.map(Number);
  if (![x1, y1, x2, y2].every(Number.isFinite)) return evalOpenEaseFallback;
  return (t: number) => evalCubicBezier(t, x1, y1, x2, y2);
}

export function resolveReaderEasing(easing: string, fallback = READER_OPEN_EASE_FALLBACK): string {
  if (!easing.trim().startsWith('linear(')) return easing;
  return supportsLinearEasing() ? easing : fallback;
}

function resolveFlightEasing(easing: string) {
  return resolveReaderEasing(easing, READER_OPEN_EASE_FALLBACK);
}

export function advanceReaderProgress(display: number, rendering: boolean, dt: number, trickle: boolean) {
  const stageTarget = rendering ? 68 : 28;
  const softCap = rendering ? 92 : 72;
  const chased = display + Math.max(0, stageTarget - display) * -Math.expm1(-5.4 * dt);
  return trickle ? chased + Math.max(0, softCap - chased) * -Math.expm1(-0.36 * dt) : chased;
}

export function sprintReaderProgress(from: number, elapsed: number) {
  if (elapsed >= READER_OPEN_SPRINT_MS) return 100;
  const t = elapsed / READER_OPEN_SPRINT_MS;
  return from + (100 - from) * Math.expm1(-3.6 * t) / Math.expm1(-3.6);
}

export interface ReaderOpeningFrame {
  mask: HTMLElement;
  cover: HTMLImageElement | null;
  knownCover: boolean;
}

export function waitForOpeningPaint(signal: AbortSignal) {
  if (signal.aborted || document.hidden) return Promise.resolve();
  return new Promise<void>(resolve => {
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(finish); });
    function finish() {
      cancelAnimationFrame(frame);
      signal.removeEventListener('abort', finish);
      document.removeEventListener('visibilitychange', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
    document.addEventListener('visibilitychange', finish, { once: true });
  });
}

export async function decodeVisibleReaderImages(content: HTMLElement, viewport: HTMLElement) {
  const bounds = viewport.getBoundingClientRect();
  const candidates: HTMLImageElement[] = [...content.querySelectorAll('img')];
  content.querySelectorAll<HTMLElement>('.epub-shadow-host, .epub-column-host').forEach(host => {
    if (host.shadowRoot) candidates.push(...host.shadowRoot.querySelectorAll('img'));
  });
  const visible = candidates.filter(image => {
    const rect = image.getBoundingClientRect();
    return rect.bottom > bounds.top && rect.top < bounds.bottom
      && rect.right > bounds.left && rect.left < bounds.right;
  });
  await Promise.allSettled(visible.map(async image => {
    image.loading = 'eager';
    await image.decode?.();
  }));
}

export function standaloneCover(flow: HTMLElement | null) {
  if (!flow) return null;
  const scope: ParentNode = flow.shadowRoot?.querySelector('.epub-doc') || flow;
  if ((scope as Element).textContent?.trim() || scope.querySelector('svg, image, video, canvas, hr')) return null;
  const images = scope.querySelectorAll('img');
  return images.length === 1 ? images[0] : null;
}

export function playShelfToReaderSplash(source: HTMLElement, target: HTMLElement, layer: HTMLElement, lowPower = isAndroid) {
  if (prefersReducedMotion() || typeof target.animate !== 'function') return null;
  const from = source.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  const bounds = layer.getBoundingClientRect();
  if (!from.width || !from.height || !to.width || !to.height) return null;

  // 保持图片等比缩放。起点用书架的裁切范围，沿途逐步展开至完整封面。
  const scale = Math.max(from.width / to.width, from.height / to.height);
  const x = from.left + from.width / 2 - (to.left + to.width / 2);
  const y = from.top + from.height / 2 - (to.top + to.height / 2);
  const clipX = Math.max(0, (to.width - from.width / scale) / 2);
  const clipY = Math.max(0, (to.height - from.height / scale) / 2);
  const sourceRadius = parseFloat(getComputedStyle(source).borderTopLeftRadius) || 0;
  const targetRadius = parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0;
  const fromBottom = from.bottom ?? (from.top + from.height);
  const toBottom = to.bottom ?? (to.top + to.height);

  const flight = document.createElement('div');
  flight.className = 'rlp-flying-cover';
  flight.setAttribute('aria-hidden', 'true');
  Object.assign(flight.style, {
    position: 'absolute',
    left: `${to.left - bounds.left}px`,
    top: `${to.top - bounds.top}px`,
    width: `${to.width}px`,
    height: `${to.height}px`,
    pointerEvents: 'none',
    willChange: 'transform',
    ...(lowPower
      ? { boxShadow: 'var(--rlp-flight-box-shadow)', borderRadius: `${targetRadius}px`, overflow: 'hidden' }
      : {})
  });
  // 桌面端改用静态阴影层，避免 WKWebView 在飞行期间每帧重算 filter: drop-shadow。
  if (!lowPower) {
    const shadowLayer = document.createElement('div');
    shadowLayer.className = 'rlp-flying-shadow';
    shadowLayer.setAttribute('aria-hidden', 'true');
    Object.assign(shadowLayer.style, {
      position: 'absolute',
      inset: '0',
      borderRadius: `${targetRadius}px`,
      boxShadow: 'var(--rlp-flight-box-shadow)',
      pointerEvents: 'none',
      zIndex: '0'
    });
    flight.append(shadowLayer);
  }
  const face = target.cloneNode(true) as HTMLElement;
  Object.assign(face.style, {
    position: 'relative',
    zIndex: '1',
    width: '100%',
    height: '100%',
    borderRadius: '0'
  });
  flight.append(face);
  layer.append(flight);

  const sourceOpacity = source.style.opacity;
  const targetOpacity = target.style.opacity;
  const flightEase = resolveReaderEasing(READER_FLIGHT_EASE);
  const evalFlightEase = resolveEasingEvaluator(flightEase);
  const timing = { duration: READER_FLIGHT_DURATION, easing: flightEase, fill: 'both' } as const;
  let movement: Animation;
  let secondary: Animation | null = null;
  let sampledEase = false;

  if (lowPower) {
    const sx0 = from.width / to.width;
    const sy0 = from.height / to.height;
    if (Math.abs(sx0 - sy0) < 0.04) {
      movement = flight.animate([
        { transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})` },
        { transform: 'translate3d(0px, 0px, 0) scale(1)' }
      ], timing);
    } else {
      sampledEase = true;
      face.style.transformOrigin = 'center center';
      face.style.willChange = 'transform';
      const steps = 16;
      const flightFrames: Keyframe[] = [];
      const faceFrames: Keyframe[] = [];
      for (let i = 0; i <= steps; i++) {
        const u = evalFlightEase(i / steps);
        const sx = sx0 + (1 - sx0) * u;
        const sy = sy0 + (1 - sy0) * u;
        const s = scale + (1 - scale) * u;
        flightFrames.push({
          transform: `translate3d(${x * (1 - u)}px, ${y * (1 - u)}px, 0) scale(${sx}, ${sy})`
        });
        faceFrames.push({
          transform: `scale(${s / sx}, ${s / sy})`
        });
      }
      const sampledTiming = { duration: READER_FLIGHT_DURATION, easing: 'linear', fill: 'both' } as const;
      movement = flight.animate(flightFrames, sampledTiming);
      secondary = face.animate(faceFrames, sampledTiming);
    }
  } else {
    movement = flight.animate([
      { transform: `translate3d(${x}px, ${y}px, 0px) scale(${scale})` },
      { transform: 'translate3d(0px, 0px, 0px) scale(1)' }
    ], timing);
    if (Math.max(clipX, clipY) < 1.5 && Math.abs(sourceRadius / scale - targetRadius) < 2) {
      face.style.borderRadius = `${targetRadius}px`;
      face.style.overflow = 'hidden';
    } else {
      secondary = face.animate([
        { clipPath: `inset(${clipY}px ${clipX}px round ${sourceRadius / scale}px)` },
        { clipPath: `inset(0px 0px round ${targetRadius}px)` }
      ], timing);
    }
  }
  source.style.opacity = '0';
  target.style.opacity = '0';

  let finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    window.removeEventListener('resize', finish);
    source.style.opacity = sourceOpacity;
    target.style.opacity = targetOpacity;
    flight.remove();
    movement.cancel();
    secondary?.cancel();
  }

  window.addEventListener('resize', finish, { once: true });
  return {
    // 落位和静态封面交接在同一次 DOM 更新中完成。
    finished: movement.finished.then(finish, finish),
    cancel: finish,
    get bottom() {
      const progress = movement.effect?.getComputedTiming?.().progress;
      if (typeof progress === 'number' && Number.isFinite(progress)) {
        const eased = sampledEase ? evalFlightEase(progress) : progress;
        return fromBottom + (toBottom - fromBottom) * eased;
      }
      return flight.isConnected ? flight.getBoundingClientRect().bottom : toBottom;
    },
    settleWithin(duration: number) {
      const remaining = timing.duration - Number(movement.currentTime || 0);
      if (remaining <= duration) return;
      movement.updatePlaybackRate(remaining / duration);
      secondary?.updatePlaybackRate(remaining / duration);
    }
  };
}

export function playSharedCoverFlight({
  source,
  target,
  layer,
  cloneElement,
  overlaySource,
  overlayDirection,
  fromRect,
  toRect,
  duration = 420,
  easing = READER_OPEN_EASE,
  shadowBox = '0 8px 22px -10px color-mix(in oklab, var(--md-shadow-color-soft) 38%, transparent)',
  shadowFrom,
  shadowTo,
  shadowOpacityFrom,
  shadowOpacityTo,
  shadowFadeEnd,
  placeholder,
  fadeOutOnLand = false,
  paused = false,
  startTime,
  lowPower = isAndroid
}: {
  source: HTMLElement;
  target: HTMLElement;
  layer: HTMLElement;
  cloneElement?: HTMLElement;
  overlaySource?: HTMLElement | null;
  overlayDirection?: 'out' | 'in';
  fromRect?: DOMRect | null;
  toRect?: DOMRect | null;
  duration?: number;
  easing?: string;
  shadowFilter?: string;
  shadowBox?: string;
  shadowFrom?: string;
  shadowTo?: string;
  filterFrom?: string;
  filterTo?: string;
  shadowOpacityFrom?: number;
  shadowOpacityTo?: number;
  shadowFadeEnd?: number;
  placeholder?: 'source' | 'target';
  fadeOutOnLand?: boolean;
  paused?: boolean;
  startTime?: number;
  lowPower?: boolean;
}) {
  if (prefersReducedMotion() || typeof target.animate !== 'function') return null;
  const from = fromRect ?? source.getBoundingClientRect();
  const to = toRect ?? target.getBoundingClientRect();
  const bounds = layer.getBoundingClientRect();
  if (!from.width || !from.height || !to.width || !to.height) return null;

  const scale = Math.max(from.width / to.width, from.height / to.height);
  const x = from.left + from.width / 2 - (to.left + to.width / 2);
  const y = from.top + from.height / 2 - (to.top + to.height / 2);
  const clipX = Math.max(0, (to.width - from.width / scale) / 2);
  const clipY = Math.max(0, (to.height - from.height / scale) / 2);
  const sourceRadius = parseFloat(getComputedStyle(source).borderTopLeftRadius) || 0;
  const targetRadius = parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0;

  // 阴影改由独立静态层通过 opacity 淡入淡出，避免 WKWebView 逐帧重算 box-shadow/drop-shadow。
  const isZeroShadow = (value?: string) => !!value && /\b0%\s*,\s*transparent\)/i.test(value);
  const hasShadowFade = (typeof shadowOpacityFrom === 'number' && typeof shadowOpacityTo === 'number')
    || !!(shadowFrom && shadowTo);
  const resolvedOpacityFrom = typeof shadowOpacityFrom === 'number'
    ? shadowOpacityFrom
    : (shadowFrom && shadowTo ? (isZeroShadow(shadowFrom) ? 0 : 1) : 1);
  const resolvedOpacityTo = typeof shadowOpacityTo === 'number'
    ? shadowOpacityTo
    : (shadowFrom && shadowTo ? (isZeroShadow(shadowTo) ? 0 : 1) : 1);
  const resolvedShadowBox = (shadowTo && !isZeroShadow(shadowTo))
    ? shadowTo
    : (shadowFrom && !isZeroShadow(shadowFrom))
      ? shadowFrom
      : shadowBox;

  const flight = document.createElement('div');
  flight.className = 'book-detail-flying-cover';
  flight.setAttribute('aria-hidden', 'true');
  Object.assign(flight.style, {
    position: 'absolute',
    left: `${to.left - bounds.left}px`,
    top: `${to.top - bounds.top}px`,
    width: `${to.width}px`,
    height: `${to.height}px`,
    zIndex: '2',
    pointerEvents: 'none',
    willChange: 'transform'
  });

  const shadowLayer = document.createElement('div');
  shadowLayer.className = 'book-detail-flying-shadow';
  shadowLayer.setAttribute('aria-hidden', 'true');
  Object.assign(shadowLayer.style, {
    position: 'absolute',
    inset: '0',
    borderRadius: `${targetRadius}px`,
    boxShadow: resolvedShadowBox,
    opacity: String(resolvedOpacityFrom),
    pointerEvents: 'none',
    willChange: 'opacity',
    zIndex: '0'
  });
  flight.append(shadowLayer);

  const face = (cloneElement ?? target).cloneNode(true) as HTMLElement;
  face.classList.remove('is-flight-slot', 'is-selected');
  Object.assign(face.style, {
    position: 'relative',
    zIndex: '1',
    width: '100%',
    height: '100%',
    aspectRatio: 'auto',
    borderRadius: '0',
    boxShadow: 'none',
    transform: 'none',
    transition: 'none',
    contentVisibility: 'visible',
    opacity: '1'
  });
  const faceImg = face.querySelector<HTMLImageElement>(':scope > img');
  if (faceImg) {
    Object.assign(faceImg.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      objectFit: 'cover'
    });
  }

  let fromTextAnim: Animation | null = null;
  let toTextAnim: Animation | null = null;
  const isCoverlessCrossfade = !fadeOutOnLand
    && !source.querySelector('img')
    && !target.querySelector('img');
  if (isCoverlessCrossfade) {
    const COVER_OVERLAY_SELECTOR = ':scope > .md-collection-badges, :scope > .book-badges, :scope > .book-progress-track, :scope > .md-select-badge, :scope > .md-collection-drop';
    const prepareTextClone = (node: HTMLElement) => {
      const clone = node.cloneNode(true) as HTMLElement;
      clone.classList.remove('is-flight-slot', 'is-selected');
      for (const overlay of clone.querySelectorAll(COVER_OVERLAY_SELECTOR)) {
        overlay.remove();
      }
      Object.assign(clone.style, {
        position: 'absolute',
        inset: '0',
        width: '100%',
        height: '100%',
        aspectRatio: 'auto',
        margin: '0',
        borderRadius: '0',
        background: 'transparent',
        boxShadow: 'none',
        transform: 'none',
        transition: 'none',
        contentVisibility: 'visible',
        pointerEvents: 'none',
        willChange: 'opacity, transform'
      });
      return clone;
    };

    face.replaceChildren();
    const fromStage = document.createElement('div');
    fromStage.setAttribute('aria-hidden', 'true');
    Object.assign(fromStage.style, {
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: `${from.width}px`,
      height: `${from.height}px`,
      transform: `translate(-50%, -50%) scale(${1 / scale})`,
      transformOrigin: 'center center',
      pointerEvents: 'none',
      zIndex: '2'
    });
    const fromLayer = prepareTextClone(source);
    fromStage.append(fromLayer);

    const toStage = document.createElement('div');
    toStage.setAttribute('aria-hidden', 'true');
    Object.assign(toStage.style, {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '3'
    });
    const toLayer = prepareTextClone(target);
    toStage.append(toLayer);

    face.append(fromStage, toStage);
    fromTextAnim = fromLayer.animate(
      [
        { opacity: 1, transform: 'scale(1)', offset: 0 },
        { opacity: 1, transform: 'scale(1)', offset: 0.15, easing: 'cubic-bezier(0.3, 0, 0.8, 0.15)' },
        { opacity: 0, transform: 'scale(0.985)', offset: 0.72 },
        { opacity: 0, transform: 'scale(0.985)', offset: 1 }
      ],
      { duration, fill: 'both' }
    );
    toTextAnim = toLayer.animate(
      [
        { opacity: 0, transform: 'scale(0.985)', offset: 0 },
        { opacity: 0, transform: 'scale(0.985)', offset: 0.15, easing: 'cubic-bezier(0.05, 0.7, 0.1, 1)' },
        { opacity: 1, transform: 'scale(1)', offset: 0.72 },
        { opacity: 1, transform: 'scale(1)', offset: 1 }
      ],
      { duration, fill: 'both' }
    );
  }

  let overlayAnim: Animation | null = null;
  const overlayNodes = overlaySource && overlayDirection
    ? [...overlaySource.querySelectorAll<HTMLElement>(
        ':scope > .md-collection-badges, :scope > .book-badges, :scope > .book-progress-track'
      )]
    : [];
  if (overlayNodes.length) {
    const overlayHost = document.createElement('div');
    overlayHost.setAttribute('aria-hidden', 'true');
    if (overlayDirection === 'out') {
      Object.assign(overlayHost.style, {
        position: 'absolute',
        left: '50%',
        top: '50%',
        width: `${from.width}px`,
        height: `${from.height}px`,
        transform: `translate(-50%, -50%) scale(${1 / scale})`,
        transformOrigin: 'center center',
        pointerEvents: 'none',
        zIndex: '4'
      });
    } else {
      Object.assign(overlayHost.style, {
        position: 'absolute',
        inset: '0',
        pointerEvents: 'none',
        zIndex: '4'
      });
    }
    for (const node of overlayNodes) {
      overlayHost.append(node.cloneNode(true));
    }
    face.append(overlayHost);

    if (overlayDirection === 'out') {
      overlayAnim = overlayHost.animate(
        [
          { opacity: 1, offset: 0, easing: 'cubic-bezier(0.3, 0, 0.8, 0.15)' },
          { opacity: 0, offset: 0.42 },
          { opacity: 0, offset: 1 }
        ],
        { duration, fill: 'both' }
      );
    } else {
      overlayAnim = overlayHost.animate(
        [
          { opacity: 0, offset: 0 },
          { opacity: 0, offset: 0.38, easing: 'cubic-bezier(0.05, 0.7, 0.1, 1)' },
          { opacity: 1, offset: 1 }
        ],
        { duration, fill: 'both' }
      );
    }
  }

  if (lowPower) {
    const faceClip = document.createElement('div');
    Object.assign(faceClip.style, {
      position: 'absolute',
      inset: '0',
      zIndex: '1',
      borderRadius: `${targetRadius}px`,
      overflow: 'hidden',
      pointerEvents: 'none'
    });
    faceClip.append(face);
    flight.append(faceClip);
  } else {
    flight.append(face);
  }
  layer.append(flight);

  const sourceOpacity = source.style.opacity;
  const targetOpacity = target.style.opacity;
  const resolvedEasing = resolveFlightEasing(easing);
  const timing = { duration, easing: resolvedEasing, fill: 'both' } as const;
  let movement: Animation;
  let secondary: Animation | null = null;
  let shadowAnim: Animation | null = null;
  let landFadeAnim: Animation | null = null;

  if (lowPower) {
    const sx0 = from.width / to.width;
    const sy0 = from.height / to.height;
    if (Math.abs(sx0 - sy0) < 0.04) {
      movement = flight.animate([
        { transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})` },
        { transform: 'translate3d(0px, 0px, 0) scale(1)' }
      ], timing);
    } else {
      face.style.transformOrigin = 'center center';
      face.style.willChange = 'transform';
      const evalEase = resolveEasingEvaluator(easing);
      const steps = 16;
      const flightFrames: Keyframe[] = [];
      const faceFrames: Keyframe[] = [];
      for (let i = 0; i <= steps; i++) {
        const u = evalEase(i / steps);
        const sx = sx0 + (1 - sx0) * u;
        const sy = sy0 + (1 - sy0) * u;
        const s = scale + (1 - scale) * u;
        flightFrames.push({
          transform: `translate3d(${x * (1 - u)}px, ${y * (1 - u)}px, 0) scale(${sx}, ${sy})`
        });
        faceFrames.push({
          transform: `scale(${s / sx}, ${s / sy})`
        });
      }
      const sampledTiming = { duration, easing: 'linear', fill: 'both' } as const;
      movement = flight.animate(flightFrames, sampledTiming);
      secondary = face.animate(faceFrames, sampledTiming);
    }
  } else {
    movement = flight.animate([
      { transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})` },
      { transform: 'translate3d(0px, 0px, 0) scale(1)' }
    ], timing);
    if (Math.max(clipX, clipY) < 1.5 && Math.abs(sourceRadius / scale - targetRadius) < 2) {
      face.style.borderRadius = `${targetRadius}px`;
      face.style.overflow = 'hidden';
    } else {
      secondary = face.animate([
        { clipPath: `inset(${clipY}px ${clipX}px round ${sourceRadius / scale}px)` },
        { clipPath: `inset(0px 0px round ${targetRadius}px)` }
      ], timing);
    }
  }

  if (hasShadowFade && resolvedOpacityFrom !== resolvedOpacityTo) {
    const shadowFrames: Keyframe[] = typeof shadowFadeEnd === 'number' && shadowFadeEnd > 0 && shadowFadeEnd < 1
      ? [
          { opacity: resolvedOpacityFrom, offset: 0, easing: 'ease-out' },
          { opacity: resolvedOpacityTo, offset: shadowFadeEnd },
          { opacity: resolvedOpacityTo, offset: 1 }
        ]
      : [{ opacity: resolvedOpacityFrom }, { opacity: resolvedOpacityTo }];
    shadowAnim = shadowLayer.animate(shadowFrames, timing);
  }

  if (fadeOutOnLand) {
    landFadeAnim = flight.animate(
      [
        { opacity: 1, offset: 0 },
        { opacity: 1, offset: 0.52, easing: 'ease-out' },
        { opacity: 0, offset: 1 }
      ],
      { duration, fill: 'both' }
    );
  }

  const allAnims = [movement, secondary, shadowAnim, landFadeAnim, overlayAnim, fromTextAnim, toTextAnim].filter((anim): anim is Animation => !!anim);
  if (paused) {
    for (const anim of allAnims) {
      anim.pause();
      anim.currentTime = 0;
    }
  } else if (typeof startTime === 'number') {
    for (const anim of allAnims) {
      anim.startTime = startTime;
    }
  }

  if (placeholder === 'source') source.classList.add('is-flight-slot');
  else source.style.opacity = '0';
  if (placeholder === 'target') target.classList.add('is-flight-slot');
  else if (!fadeOutOnLand) target.style.opacity = '0';

  function finish() {
    if (!flight.isConnected) return;
    window.removeEventListener('resize', finish);
    if (placeholder === 'source') source.classList.remove('is-flight-slot');
    else source.style.opacity = sourceOpacity;
    if (placeholder === 'target') target.classList.remove('is-flight-slot');
    else target.style.opacity = targetOpacity;
    flight.remove();
    for (const anim of allAnims) anim.cancel();
  }

  function seek(progress: number) {
    if (!flight.isConnected) return;
    const clamped = Math.max(0, Math.min(1, progress));
    const time = clamped * duration;
    for (const anim of allAnims) {
      anim.pause();
      anim.currentTime = time;
    }
  }

  function play(syncStartTime?: number) {
    if (!flight.isConnected) return;
    const anchorTime = typeof syncStartTime === 'number'
      ? syncStartTime
      : (typeof document.timeline?.currentTime === 'number' ? document.timeline.currentTime : undefined);
    for (const anim of allAnims) {
      anim.playbackRate = 1;
      anim.currentTime = 0;
      anim.play();
      if (typeof anchorTime === 'number') anim.startTime = anchorTime;
    }
  }

  function playTo(target: 0 | 1, settleDuration?: number, syncStartTime?: number) {
    if (!flight.isConnected) return;
    const current = Math.max(0, Math.min(1, Number(movement.currentTime ?? 0) / duration));
    const distance = target - current;
    if (Math.abs(distance) < 0.001) {
      seek(target);
      finish();
      return;
    }
    const runDuration = Math.max(1, settleDuration ?? Math.abs(distance) * duration);
    const start = current * duration;
    const rate = (target * duration - start) / runDuration;
    const anchorTime = typeof syncStartTime === 'number'
      ? syncStartTime
      : (typeof document.timeline?.currentTime === 'number' ? document.timeline.currentTime : undefined);
    for (const anim of allAnims) {
      anim.playbackRate = rate;
      anim.currentTime = start;
      anim.play();
      if (typeof anchorTime === 'number') anim.startTime = anchorTime - start / rate;
    }
  }

  window.addEventListener('resize', finish, { once: true });
  return {
    finished: movement.finished.then(finish, () => {}),
    seek,
    play,
    playTo,
    cancel: finish
  };
}

function clipFrom(rect: DOMRect, bounds: DOMRect, radius: number) {
  return `inset(${rect.top - bounds.top}px ${bounds.right - rect.right}px ${bounds.bottom - rect.bottom}px ${rect.left - bounds.left}px round ${radius}px)`;
}

function matchCover(source: HTMLImageElement, target: HTMLImageElement, known: boolean) {
  if (!source.naturalWidth || !target.naturalWidth || !source.naturalHeight || !target.naturalHeight) return false;
  const ratio = (source.naturalWidth / source.naturalHeight) / (target.naturalWidth / target.naturalHeight);
  if (Math.abs(ratio - 1) > 0.05) return false;
  if (known || source.currentSrc === target.currentSrc) return true;
  // 书架通常存的是缩略图，URL 不同。小图采样也能区分 EPUB 封面与卷首的其它插图。
  const canvas = document.createElement('canvas');
  canvas.width = 12;
  canvas.height = 24;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return false;
  try {
    context.drawImage(source, 0, 0, 12, 12);
    context.drawImage(target, 0, 12, 12, 12);
    const { data } = context.getImageData(0, 0, 12, 24);
    const half = data.length / 2;
    let error = 0;
    for (let index = 0; index < half; index++) error += Math.abs(data[index] - data[index + half]);
    return error / half < 7;
  } catch {
    return false;
  }
}

function sharedCover(target: HTMLImageElement, bounds: DOMRect) {
  const box = target.getBoundingClientRect();
  const viewport = target.closest('[data-reader-scroll]')?.getBoundingClientRect() || bounds;
  const style = getComputedStyle(target);
  const { objectFit, objectPosition, backgroundColor, boxShadow } = style;
  if (!box.width || !box.height || !['fill', 'contain', 'scale-down'].includes(objectFit)) return null;

  // 窄屏的 img 盒子可能比 object-fit: contain 实际画出的图片更高。
  const scale = Math.min(box.width / target.naturalWidth, box.height / target.naturalHeight);
  const fit = objectFit === 'scale-down' ? Math.min(1, scale) : scale;
  const width = objectFit === 'fill' ? box.width : target.naturalWidth * fit;
  const height = objectFit === 'fill' ? box.height : target.naturalHeight * fit;
  const xInset = (box.width - width) / 2;
  const yInset = (box.height - height) / 2;
  const radius = parseFloat(style.borderTopLeftRadius) || 0;
  if (Math.max(xInset, yInset) > 0.5) {
    if (objectPosition !== '50% 50%' || backgroundColor !== 'rgba(0, 0, 0, 0)' || boxShadow !== 'none'
      || Math.max(xInset, yInset) < radius) return null;
  }
  const rect = new DOMRect(box.left + xInset, box.top + yInset, width, height);
  if (rect.top < viewport.top - 0.5 || rect.bottom > viewport.bottom + 0.5
    || rect.left < viewport.left - 0.5 || rect.right > viewport.right + 0.5) return null;
  return { target, rect, style };
}

export function playReaderOpening({
  backdrop, underlay, face, shadow, meta, frame, flightFinished, onExpand, onFinish, lowPower = isAndroid
}: {
  backdrop: HTMLElement;
  underlay: HTMLElement;
  face: HTMLElement;
  shadow: HTMLElement;
  meta: HTMLElement;
  frame: ReaderOpeningFrame;
  flightFinished?: Promise<void>;
  onExpand: () => void;
  onFinish: () => void;
  lowPower?: boolean;
}) {
  const { mask, cover: target } = frame;
  if (!mask.isConnected || typeof meta.animate !== 'function' || prefersReducedMotion()) return null;
  const animations: Animation[] = [];
  const restore: Array<() => void> = [];
  const paint = new AbortController();
  let releaseWaits!: () => void;
  const interrupted = new Promise<void>(resolve => { releaseWaits = resolve; });
  let forced = false;

  function setStyle(element: HTMLElement, property: string, value: string) {
    const original = element.style.getPropertyValue(property);
    element.style.setProperty(property, value);
    restore.push(() => element.style.setProperty(property, original));
  }

  const openEase = resolveReaderEasing(READER_OPEN_EASE);

  function animate(element: HTMLElement, keyframes: Keyframe[], duration = READER_OPEN_DURATION) {
    const animation = element.animate(keyframes, { duration: forced ? 0 : duration, easing: openEase, fill: 'both' });
    animation.finished.catch(() => {});
    animations.push(animation);
    return animation;
  }

  function forceEnd() {
    forced = true;
    for (const animation of animations) animation.finish();
    releaseWaits();
  }

  const timer = window.setTimeout(forceEnd, OPEN_WATCHDOG_MS);
  window.addEventListener('resize', forceEnd, { once: true });

  function stop() {
    if (paint.signal.aborted) return;
    paint.abort();
    releaseWaits();
    window.clearTimeout(timer);
    window.removeEventListener('resize', forceEnd);
    animations.forEach(animation => animation.cancel());
    restore.reverse().forEach(reset => reset());
  }

  async function prepareCover() {
    const source = face.querySelector('img');
    if (!source || !target?.naturalWidth || !target.isConnected) return null;
    if (!sharedCover(target, mask.getBoundingClientRect())) return null;
    try {
      if (!source.naturalWidth) await source.decode();
      const url = target.currentSrc || target.src;
      const checkNativeCover = !frame.knownCover && /^(asset:\/\/|https?:\/\/asset\.)localhost\//.test(url);
      if (!checkNativeCover && !matchCover(source, target, frame.knownCover)) return null;
      const copy = new Image();
      // asset 页图平时不请求 CORS。仅在需要像素比对时请求可读副本。
      if (checkNativeCover) copy.crossOrigin = 'anonymous';
      copy.src = url;
      await copy.decode();
      return !checkNativeCover || matchCover(source, copy, false) ? copy : null;
    } catch {
      return null;
    }
  }

  async function run() {
    const metaStyle = getComputedStyle(meta);
    const clear = animate(meta, [
      { opacity: metaStyle.opacity, transform: metaStyle.transform },
      { opacity: 0, transform: 'translate(-50%, 7px)' }
    ], READER_OPEN_CLEAR_MS);
    const [copy] = await Promise.race([
      Promise.all([prepareCover(), clear.finished, flightFinished]),
      interrupted.then(() => [null] as const)
    ]);
    if (paint.signal.aborted) return;

    const bounds = mask.getBoundingClientRect();
    const from = face.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(face).borderTopLeftRadius) || 0;
    const shared = copy && target?.isConnected ? sharedCover(target, bounds) : null;
    onExpand();
    if (!from.width || !from.height || !bounds.width || !bounds.height || !mask.isConnected) {
      setStyle(mask, 'clip-path', FULL_CLIP);
      setStyle(mask, 'opacity', '1');
      await waitForOpeningPaint(paint.signal);
      if (!paint.signal.aborted) onFinish();
      return;
    }

    const to = shared?.rect ?? bounds;
    const targetRadius = shared ? (parseFloat(shared.style.borderTopLeftRadius) || 0) : 0;
    const endLocalRadius = targetRadius > 0
      ? targetRadius / Math.max(1, (to.width / from.width + to.height / from.height) / 2)
      : 0;
    const endClip = endLocalRadius > 0 ? `inset(0px round ${endLocalRadius.toFixed(2)}px)` : FULL_CLIP;
    const start = animations.length;

    if (lowPower) {
      if (shared && copy) {
        const { filter, backgroundColor } = shared.style;
        Object.assign(copy.style, {
          position: 'absolute', inset: '0', display: 'block',
          width: '100%', height: '100%', objectFit: 'fill', filter, backgroundColor
        });
        const source = face.querySelector('img');
        if (source) setStyle(source, 'visibility', 'hidden');
        face.append(copy);
        restore.push(() => copy.remove());
        setStyle(shared.target, 'opacity', '0');
        setStyle(mask, 'clip-path', 'none');
        setStyle(mask, 'opacity', '1');
        animate(backdrop, [{ opacity: 1 }, { opacity: 0 }], READER_OPEN_DURATION * 0.65);
        animate(face, [
          { transform: 'translate3d(0px, 0px, 0px) scale(1, 1)' },
          { transform: `translate3d(${to.left - from.left}px, ${to.top - from.top}px, 0px) scale(${to.width / from.width}, ${to.height / from.height})` }
        ]);
        if (radius > 0 || endLocalRadius > 0) {
          setStyle(face, 'border-radius', '0px');
          animate(face, [
            { clipPath: `inset(0px round ${radius}px)` },
            { clipPath: endClip }
          ]);
        }
        animate(shadow, [{ opacity: 1 }, { opacity: 0 }], Math.round(READER_OPEN_DURATION * 0.35));
      } else {
        const originX = from.left + from.width / 2 - bounds.left;
        const originY = from.top + from.height / 2 - bounds.top;
        setStyle(mask, 'clip-path', 'none');
        setStyle(mask, 'transform-origin', `${originX}px ${originY}px`);
        setStyle(backdrop, 'visibility', 'hidden');
        setStyle(underlay, 'visibility', 'visible');
        const tint = underlay.firstElementChild;
        if (tint instanceof HTMLElement) animate(tint, [{ opacity: 1 }, { opacity: 0 }], Math.round(READER_OPEN_DURATION * 0.55));
        animate(mask, [
          { transform: 'translate3d(0px, 0px, 0px) scale(0.92)' },
          { transform: 'translate3d(0px, 0px, 0px) scale(1)' }
        ], Math.round(READER_OPEN_DURATION * 0.85));
        animate(mask, [{ opacity: 0 }, { opacity: 1 }], Math.round(READER_OPEN_DURATION * 0.55));
        animate(face, [
          { transform: 'translate3d(0px, 0px, 0px) scale(1)' },
          { transform: 'translate3d(0px, 0px, 0px) scale(1.16)' }
        ], Math.round(READER_OPEN_DURATION * 0.5));
        animate(face, [{ opacity: 1 }, { opacity: 0 }], Math.round(READER_OPEN_DURATION * 0.52));
        animate(shadow, [{ opacity: 1 }, { opacity: 0 }], Math.round(READER_OPEN_DURATION * 0.35));
      }
    } else {
      const movement = [
        { transform: 'translate3d(0px, 0px, 0px) scale(1, 1)' },
        { transform: `translate3d(${to.left - from.left}px, ${to.top - from.top}px, 0px) scale(${to.width / from.width}, ${to.height / from.height})` }
      ];
      const crop = [
        { clipPath: `inset(0px round ${radius}px)` },
        { clipPath: endClip }
      ];

      if (shared && copy) {
        const { filter, backgroundColor } = shared.style;
        Object.assign(copy.style, {
          position: 'absolute', inset: '0', display: 'block',
          width: '100%', height: '100%', objectFit: 'fill', filter, backgroundColor
        });
        const source = face.querySelector('img');
        if (source) setStyle(source, 'visibility', 'hidden');
        face.append(copy);
        restore.push(() => copy.remove());
        // 展开时只绘制加载封面。真实首屏仍留在原来的阅读层和位置。
        setStyle(shared.target, 'opacity', '0');
        setStyle(mask, 'clip-path', FULL_CLIP);
        animate(backdrop, [{ opacity: 1 }, { opacity: 0 }], READER_OPEN_DURATION * 0.65);
      } else {
        animate(mask, [
          { clipPath: clipFrom(from, bounds, radius) },
          { clipPath: FULL_CLIP }
        ]);
        setStyle(backdrop, 'visibility', 'hidden');
        setStyle(underlay, 'visibility', 'visible');
        const tint = underlay.firstElementChild;
        if (tint instanceof HTMLElement) animate(tint, [{ opacity: 1 }, { opacity: 0 }], READER_OPEN_DURATION * 0.55);
        animate(face, [{ opacity: 1 }, { opacity: 0 }], READER_OPEN_DURATION * 0.55);
      }

      setStyle(face, 'border-radius', '0px');
      animate(face, movement);
      if (radius > 0 || endLocalRadius > 0) animate(face, crop);
      // 阴影仅原地淡出，避免 WKWebView 把 box-shadow 放大近 10 倍造成全屏瓦片重绘掉帧。
      animate(shadow, [{ opacity: 1 }, { opacity: 0 }], Math.round(READER_OPEN_DURATION * 0.35));
    }
    await Promise.all(animations.slice(start).map(animation => animation.finished));
    if (lowPower && shared && copy && !paint.signal.aborted) {
      // 在加载封面正下方先让真实首屏满不透明度落位，再跨过一次绘制移除加载层。
      shared.target.style.setProperty('opacity', '1');
    }
    // 保持 fill 终点跨过一次绘制，再同帧移除加载页并交还封面。
    await waitForOpeningPaint(paint.signal);
    if (!paint.signal.aborted) onFinish();
  }

  void run().catch(async () => {
    if (paint.signal.aborted) return;
    setStyle(mask, 'clip-path', FULL_CLIP);
    setStyle(mask, 'opacity', '1');
    await waitForOpeningPaint(paint.signal);
    if (!paint.signal.aborted) onFinish();
  });
  return { cancel: stop };
}

export function playReaderErrorReveal({
  backdrop, face, shadow, meta, errorMask, errorSurface, flightFinished, minDelay = 0, onReveal, onFinish
}: {
  backdrop: HTMLElement;
  face: HTMLElement;
  shadow: HTMLElement;
  meta: HTMLElement;
  errorMask: HTMLElement;
  errorSurface: HTMLElement;
  flightFinished?: Promise<void>;
  minDelay?: number;
  onReveal: () => void;
  onFinish: () => void;
}) {
  if (!errorMask.isConnected || typeof face.animate !== 'function' || prefersReducedMotion()) return null;
  const animations: Animation[] = [];
  const restore: Array<() => void> = [];
  const paint = new AbortController();
  let releaseWaits!: () => void;
  const interrupted = new Promise<void>(resolve => { releaseWaits = resolve; });
  let forced = false;
  let delayTimer: number | undefined;

  function setStyle(element: HTMLElement, property: string, value: string) {
    const original = element.style.getPropertyValue(property);
    element.style.setProperty(property, value);
    restore.push(() => element.style.setProperty(property, original));
  }

  function animate(element: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    const animation = element.animate(keyframes, {
      ...options,
      duration: forced ? 0 : options.duration,
      delay: forced ? 0 : (options.delay ?? 0),
      fill: 'both'
    });
    animation.finished.catch(() => {});
    animations.push(animation);
    return animation;
  }

  function forceEnd() {
    forced = true;
    window.clearTimeout(delayTimer);
    for (const animation of animations) animation.finish();
    releaseWaits();
  }

  const timer = window.setTimeout(forceEnd, OPEN_WATCHDOG_MS);
  window.addEventListener('resize', forceEnd, { once: true });

  function stop() {
    if (paint.signal.aborted) return;
    paint.abort();
    releaseWaits();
    window.clearTimeout(delayTimer);
    window.clearTimeout(timer);
    window.removeEventListener('resize', forceEnd);
    animations.forEach(animation => animation.cancel());
    restore.reverse().forEach(reset => reset());
  }

  function waitDelay(ms: number) {
    if (ms <= 0 || forced) return Promise.resolve();
    return new Promise<void>(resolve => {
      delayTimer = window.setTimeout(resolve, ms);
    });
  }

  async function run() {
    const metaStyle = getComputedStyle(meta);
    const metaVisible = parseFloat(metaStyle.opacity) > 0.01;
    const clearMeta = metaVisible
      ? animate(meta, [
          { opacity: metaStyle.opacity, transform: metaStyle.transform },
          { opacity: 0, transform: 'translate(-50%, 7px)' }
        ], { duration: READER_OPEN_CLEAR_MS, easing: EXIT_EASE }).finished
      : Promise.resolve();

    await Promise.race([
      Promise.all([clearMeta, flightFinished, waitDelay(minDelay)]),
      interrupted
    ]);
    if (paint.signal.aborted) return;

    onReveal();
    // 加载页与失败页共用同一纸面背景：同帧显露失败层并隐藏加载层背景，避免双层渐变叠加或闪白。
    setStyle(errorMask, 'opacity', '1');
    setStyle(backdrop, 'visibility', 'hidden');
    setStyle(face, 'transform-origin', 'center center');
    setStyle(shadow, 'transform-origin', 'center center');

    const start = animations.length;
    const coverExit: Keyframe[] = [
      { opacity: 1, transform: 'translate3d(0px, 0px, 0px) scale(1)' },
      { opacity: 0, transform: 'translate3d(0px, -10px, 0px) scale(0.92)' }
    ];
    animate(face, coverExit, { duration: ERROR_COVER_EXIT_MS, easing: EXIT_EASE });
    animate(shadow, coverExit, { duration: ERROR_COVER_EXIT_MS, easing: EXIT_EASE });
    animate(errorSurface, [
      { opacity: 0, transform: 'translate3d(0px, 10px, 0px) scale(0.96)' },
      { opacity: 1, transform: 'translate3d(0px, 0px, 0px) scale(1)' }
    ], { duration: ERROR_SURFACE_ENTER_MS, delay: ERROR_SURFACE_DELAY_MS, easing: resolveReaderEasing(READER_OPEN_EASE) });

    await Promise.all(animations.slice(start).map(animation => animation.finished));
    await waitForOpeningPaint(paint.signal);
    if (!paint.signal.aborted) onFinish();
  }

  void run().catch(async () => {
    if (paint.signal.aborted) return;
    setStyle(errorMask, 'opacity', '1');
    await waitForOpeningPaint(paint.signal);
    if (!paint.signal.aborted) onFinish();
  });
  return { cancel: stop };
}
