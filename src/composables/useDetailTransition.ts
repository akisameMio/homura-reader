/* ============================================================================
   HOMURA · 书本 / 系列详情页容器形变与共享元素过渡
   ----------------------------------------------------------------------------
   - 桌面端与移动端统一采用全视口覆盖 + 全屏景深遮罩（包含 SideNav）；
   - 打开走正向强调缓出曲线、关闭走利落收束曲线，支持 Android 预见式返回；
   - 详情内容原地微浮淡入，避免跟随入口坐标产生白板空洞与文字裁切；
   - 当主封面已滚动出视口或无可用锚点时，关闭自动降级为轻缩淡出。
   ========================================================================== */

import { isAndroid } from '../services/platform.ts';
import { prefersReducedMotion } from '../services/spring.ts';

export const DETAIL_OPEN_DURATION = 480;
export const DETAIL_CLOSE_DURATION = 380;
export const DETAIL_FALLBACK_CLOSE_DURATION = 260;
export const DETAIL_OPEN_EASE = 'cubic-bezier(0.2, 0.68, 0.18, 1)';
export const DETAIL_CLOSE_EASE = 'cubic-bezier(0.25, 0.7, 0.15, 1)';
export const DETAIL_GHOST_REVEAL_RATIO = 0.62;

export const DETAIL_COVER_SHADOW_DESKTOP = [
  '0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent)',
  '0 12px 28px -10px color-mix(in oklab, var(--md-shadow-color-soft) 38%, transparent)',
  '0 24px 48px -20px color-mix(in oklab, var(--md-shadow-color-soft) 22%, transparent)'
].join(', ');
export const DETAIL_COVER_SHADOW_DESKTOP_ZERO = [
  '0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 0%, transparent)',
  '0 12px 28px -10px color-mix(in oklab, var(--md-shadow-color-soft) 0%, transparent)',
  '0 24px 48px -20px color-mix(in oklab, var(--md-shadow-color-soft) 0%, transparent)'
].join(', ');
export const DETAIL_COVER_SHADOW_ANDROID = '0 8px 22px -10px color-mix(in oklab, var(--md-shadow-color-soft) 38%, transparent)';
export const DETAIL_COVER_SHADOW_ANDROID_ZERO = '0 8px 22px -10px color-mix(in oklab, var(--md-shadow-color-soft) 0%, transparent)';
export const DETAIL_COVER_FILTER_DESKTOP = [
  'drop-shadow(0 2px 4px color-mix(in oklab, var(--md-shadow-color-soft) 22%, transparent))',
  'drop-shadow(0 12px 20px color-mix(in oklab, var(--md-shadow-color-soft) 32%, transparent))',
  'drop-shadow(0 22px 32px color-mix(in oklab, var(--md-shadow-color-soft) 18%, transparent))'
].join(' ');
export const DETAIL_COVER_FILTER_DESKTOP_ZERO = [
  'drop-shadow(0 2px 4px color-mix(in oklab, var(--md-shadow-color-soft) 0%, transparent))',
  'drop-shadow(0 12px 20px color-mix(in oklab, var(--md-shadow-color-soft) 0%, transparent))',
  'drop-shadow(0 22px 32px color-mix(in oklab, var(--md-shadow-color-soft) 0%, transparent))'
].join(' ');

const TIMELINE = 1000;
const FULL_CLIP = 'inset(0px 0px 0px 0px round 0px)';
const IDENTITY = 'translate3d(0px, 0px, 0px)';
const DETAIL_ACCELERATE_EASE = 'cubic-bezier(0.3, 0, 0.8, 0.15)';

export interface DetailAnchor {
  inset: string;
  radius: string;
  clipPath: string;
}

export interface DetailTransitionController {
  destroy(): void;
  seek(position: number): void;
  pause(): number;
  playTo(target: 0 | 1, done: () => void, settleDuration?: number, startTime?: number): void;
  isFallback: boolean;
}

export function measureDetailAnchor(card: HTMLElement | null): DetailAnchor | null {
  const rect = card?.getBoundingClientRect();
  if (!card || !rect) return null;
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = Math.max(window.innerHeight, document.documentElement.clientHeight);
  const x = Math.max(0, rect.left);
  const y = Math.max(0, rect.top);
  const endX = Math.min(viewportWidth, rect.right);
  const endY = Math.min(viewportHeight, rect.bottom);
  if (endX <= x || endY <= y) return null;
  const radius = `${parseFloat(getComputedStyle(card).borderTopLeftRadius) || 0}px`;
  const inset = `${y}px ${viewportWidth - endX}px ${viewportHeight - endY}px ${x}px`;
  return {
    inset,
    radius,
    clipPath: `inset(${inset} round ${radius})`
  };
}

export function isHeroCoverVisible(heroCover: HTMLElement | null) {
  if (!heroCover?.isConnected) return false;
  const rect = heroCover.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const viewportHeight = Math.max(window.innerHeight, document.documentElement.clientHeight);
  return rect.bottom > 0 && rect.top < viewportHeight;
}

export function resolveDetailBackLayer(
  origin: HTMLElement | null,
  lowPower = isAndroid,
  nested = false
): HTMLElement | null {
  if (lowPower || nested || typeof document === 'undefined') return null;
  if (origin?.closest('.collection-detail-layer')) return null;
  const candidate = origin?.closest<HTMLElement>('.library-back-layer')
    ?? document.querySelector<HTMLElement>('.library-back-layer');
  if (!candidate || candidate.classList.contains('is-under-reader')) return null;
  if (candidate.querySelector('.custom-background')) return null;
  return candidate;
}

function createTimelineDriver(
  animations: Animation[],
  opening: boolean,
  initialProgress: number,
  defaultOpenMs: number,
  defaultCloseMs: number,
  onInterrupted: () => void,
  onCleanup?: () => void
) {
  let settlement = 0;
  let disposed = false;

  const timelinePosition = (position: number) => (opening ? 1 - position : position);

  for (const animation of animations) {
    animation.addEventListener('cancel', () => {
      if (!disposed) onInterrupted();
    });
    animation.pause();
    animation.currentTime = timelinePosition(initialProgress) * TIMELINE;
  }

  function progress() {
    if (!animations.length) return 0;
    return timelinePosition(Number(animations[0].currentTime ?? 0) / TIMELINE);
  }

  function seek(position: number) {
    const time = timelinePosition(position) * TIMELINE;
    for (const animation of animations) animation.currentTime = time;
  }

  function destroy() {
    if (disposed) return;
    disposed = true;
    for (const animation of animations) animation.cancel();
    onCleanup?.();
  }

  return {
    destroy,
    seek,
    pause() {
      settlement++;
      const position = progress();
      for (const animation of animations) animation.pause();
      seek(position);
      return position;
    },
    playTo(target: 0 | 1, done: () => void, settleDuration?: number, startTime?: number) {
      const version = ++settlement;
      const position = progress();
      const distance = target - position;
      if (Math.abs(distance) < 0.001) {
        seek(target);
        done();
        return;
      }
      const duration = settleDuration ?? Math.abs(distance) * (target === 0 ? defaultOpenMs : defaultCloseMs);
      const start = timelinePosition(position) * TIMELINE;
      const rate = (timelinePosition(target) * TIMELINE - start) / duration;
      try {
        const now = typeof startTime === 'number' ? startTime : document.timeline.currentTime;
        for (const animation of animations) {
          animation.playbackRate = rate;
          animation.currentTime = start;
          animation.play();
          if (typeof now === 'number') animation.startTime = now - start / rate;
        }
        void Promise.all(animations.map(animation => animation.finished)).then(() => {
          if (!disposed && settlement === version) done();
        }, () => {
          if (!disposed && settlement === version) onInterrupted();
        });
      } catch {
        onInterrupted();
      }
    }
  };
}

export function createDetailTransition({
  clip,
  scrim,
  surface,
  detail,
  anchor,
  initialProgress,
  onInterrupted,
  opening = false
}: {
  clip: HTMLElement;
  clipFrame?: HTMLElement | null;
  scrim?: HTMLElement | null;
  surface: HTMLElement;
  detail: HTMLElement;
  backLayer?: HTMLElement | null;
  anchor: DetailAnchor;
  initialProgress: number;
  onInterrupted: () => void;
  opening?: boolean;
  lowPower?: boolean;
}): DetailTransitionController | null {
  if (prefersReducedMotion() || typeof clip.animate !== 'function'
    || !CSS.supports('clip-path', anchor.clipPath)) return null;

  const animations: Animation[] = [];
  const add = (element: HTMLElement, frames: Keyframe[]) => {
    animations.push(element.animate(frames, { duration: TIMELINE, fill: 'both' }));
  };

  try {
    add(clip, opening ? [
      { clipPath: anchor.clipPath, easing: DETAIL_OPEN_EASE, offset: 0 },
      { clipPath: FULL_CLIP, offset: 1 }
    ] : [
      { clipPath: FULL_CLIP, easing: DETAIL_CLOSE_EASE, offset: 0 },
      { clipPath: anchor.clipPath, offset: 1 }
    ]);

    add(surface, opening ? [
      { opacity: 0.18, easing: 'ease-out', offset: 0 },
      { opacity: 1, offset: 0.28 },
      { opacity: 1, offset: 1 }
    ] : [
      { opacity: 1, offset: 0 },
      { opacity: 1, offset: 0.62, easing: 'ease-in' },
      { opacity: 0.35, offset: 0.88, easing: 'ease-out' },
      { opacity: 0, offset: 1 }
    ]);

    add(detail, opening ? [
      { opacity: 0, transform: 'translate3d(0px, 14px, 0px)', visibility: 'hidden', offset: 0 },
      { opacity: 0, transform: 'translate3d(0px, 14px, 0px)', visibility: 'hidden', offset: 0.08, easing: DETAIL_OPEN_EASE },
      { opacity: 1, transform: IDENTITY, visibility: 'visible', offset: 0.62 },
      { opacity: 1, transform: IDENTITY, visibility: 'visible', offset: 1 }
    ] : [
      { opacity: 1, transform: IDENTITY, offset: 0 },
      { opacity: 1, transform: IDENTITY, offset: 0.04, easing: DETAIL_ACCELERATE_EASE },
      { opacity: 0, transform: 'translate3d(0px, 8px, 0px)', offset: 0.4 },
      { opacity: 0, transform: 'translate3d(0px, 8px, 0px)', offset: 1 }
    ]);

    if (scrim) {
      add(scrim, opening ? [
        { opacity: 0, offset: 0 },
        { opacity: 1, offset: 0.32, easing: 'ease-out' },
        { opacity: 1, offset: 0.85 },
        { opacity: 0, offset: 1 }
      ] : [
        { opacity: 1, offset: 0 },
        { opacity: 0.9, offset: 0.45, easing: 'ease-out' },
        { opacity: 0, offset: 1 }
      ]);
    }

    const driver = createTimelineDriver(
      animations,
      opening,
      initialProgress,
      DETAIL_OPEN_DURATION,
      DETAIL_CLOSE_DURATION,
      onInterrupted
    );
    return { ...driver, isFallback: false };
  } catch {
    for (const animation of animations) animation.cancel();
    return null;
  }
}

export function createDetailFallbackTransition({
  clip,
  scrim,
  initialProgress,
  onInterrupted
}: {
  clip: HTMLElement;
  scrim?: HTMLElement | null;
  backLayer?: HTMLElement | null;
  initialProgress: number;
  onInterrupted: () => void;
  lowPower?: boolean;
}): DetailTransitionController | null {
  if (prefersReducedMotion() || typeof clip.animate !== 'function') return null;

  const animations: Animation[] = [];
  const previousOrigin = clip.style.transformOrigin;

  try {
    clip.style.transformOrigin = 'center center';
    animations.push(clip.animate([
      { opacity: 1, transform: 'scale(1)', easing: DETAIL_CLOSE_EASE, offset: 0 },
      { opacity: 0, transform: 'scale(0.97)', offset: 1 }
    ], { duration: TIMELINE, fill: 'both' }));

    if (scrim) {
      animations.push(scrim.animate([
        { opacity: 0.7, offset: 0 },
        { opacity: 0, offset: 1 }
      ], { duration: TIMELINE, fill: 'both' }));
    }

    const driver = createTimelineDriver(
      animations,
      false,
      initialProgress,
      200,
      DETAIL_FALLBACK_CLOSE_DURATION,
      onInterrupted,
      () => {
        clip.style.transformOrigin = previousOrigin;
      }
    );
    return { ...driver, isFallback: true };
  } catch {
    clip.style.transformOrigin = previousOrigin;
    for (const animation of animations) animation.cancel();
    return null;
  }
}
