import type { InjectionKey, ShallowRef } from 'vue';
import {
  createSpringLinearEasing,
  prefersReducedMotion,
  supportsLinearEasing
} from '../services/spring.ts';

export const settingsSelectBackKey: InjectionKey<ShallowRef<(() => void) | null>> = Symbol('settings-select-back');

export const PREDICTIVE_BACK_PREVIEW_CAP = 0.28;

export function scalePredictiveBackProgress(progress: number, start = 0) {
  const clamped = Math.max(0, Math.min(1, progress));
  const ceiling = Math.max(start, PREDICTIVE_BACK_PREVIEW_CAP);
  return start + (ceiling - start) * clamped;
}

export const SETTINGS_OPEN_SPRING = { stiffness: 260, damping: 1, samples: 32 } as const;
export const SETTINGS_CLOSE_SPRING = { stiffness: 400, damping: 1, samples: 32 } as const;
const SETTINGS_OPEN_CURVE = createSpringLinearEasing(SETTINGS_OPEN_SPRING);
const SETTINGS_CLOSE_CURVE = createSpringLinearEasing(SETTINGS_CLOSE_SPRING);

export const SETTINGS_OPEN_DURATION = SETTINGS_OPEN_CURVE.duration;
export const SETTINGS_CLOSE_DURATION = SETTINGS_CLOSE_CURVE.duration;
export const SETTINGS_OPEN_EASE = SETTINGS_OPEN_CURVE.easing;
export const SETTINGS_CLOSE_EASE = SETTINGS_CLOSE_CURVE.easing;
export const SETTINGS_OPEN_EASE_FALLBACK = 'cubic-bezier(0.55, 0, 0.65, 0.88)';
export const SETTINGS_CLOSE_EASE_FALLBACK = 'cubic-bezier(0.35, 0.12, 0.45, 1)';

export function resolveSettingsEasing(easing: string, fallback: string): string {
  if (!easing.trim().startsWith('linear(')) return easing;
  return supportsLinearEasing() ? easing : fallback;
}

const TIMELINE = 1000;
const FULL_CLIP = 'inset(0px 0px 0px 0px round 0px)';
const IDENTITY = 'translate3d(0px, 0px, 0px)';

export function buildSettingsSurroundClip(inset: string) {
  const [top, right, bottom, left] = inset.trim().split(/\s+/);
  if (!top || !right || !bottom || !left) return '';
  const endX = `calc(100% - ${right})`;
  const endY = `calc(100% - ${bottom})`;
  return `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 ${top}, ${left} ${top}, ${left} ${endY}, ${endX} ${endY}, ${endX} ${top}, ${left} ${top}, 0 ${top})`;
}

export function measureSettingsTransition(_page: HTMLElement | null, card: HTMLElement | null) {
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = Math.max(window.innerHeight, document.documentElement.clientHeight);
  const insets = { left: '0px', right: '0px' };
  const rect = card?.getBoundingClientRect();
  if (!card || !rect) return { insets, anchor: null };
  const x = Math.max(0, rect.left);
  const y = Math.max(0, rect.top);
  const endX = Math.min(viewportWidth, rect.right);
  const endY = Math.min(viewportHeight, rect.bottom);
  if (endX <= x || endY <= y) return { insets, anchor: null };
  const radius = `${parseFloat(getComputedStyle(card).borderTopLeftRadius) || 0}px`;
  const inset = `${y}px ${viewportWidth - endX}px ${viewportHeight - endY}px ${x}px`;
  return {
    insets,
    anchor: {
      inset, radius,
      clipPath: `inset(${inset} round ${radius})`,
      transform: `translate3d(${x}px, ${y}px, 0px)`
    }
  };
}

export interface SettingsTransitionTiming {
  openDuration?: number;
  closeDuration?: number;
  openEase?: string;
  closeEase?: string;
  openFallback?: string;
  closeFallback?: string;
}

export function createSettingsTransition(
  clip: HTMLElement,
  surface: HTMLElement,
  detail: HTMLElement,
  anchor: NonNullable<ReturnType<typeof measureSettingsTransition>['anchor']>,
  initialProgress: number,
  onInterrupted: () => void,
  opening = false,
  timing?: SettingsTransitionTiming
) {
  if (prefersReducedMotion() || typeof clip.animate !== 'function'
    || !CSS.supports('clip-path', anchor.clipPath)) return null;
  const openDuration = timing?.openDuration ?? SETTINGS_OPEN_DURATION;
  const closeDuration = timing?.closeDuration ?? SETTINGS_CLOSE_DURATION;
  const openEase = resolveSettingsEasing(
    timing?.openEase ?? SETTINGS_OPEN_EASE,
    timing?.openFallback ?? SETTINGS_OPEN_EASE_FALLBACK
  );
  const closeEase = resolveSettingsEasing(
    timing?.closeEase ?? SETTINGS_CLOSE_EASE,
    timing?.closeFallback ?? SETTINGS_CLOSE_EASE_FALLBACK
  );
  const animations: Animation[] = [];
  let settlement = 0;
  let disposed = false;

  function timelinePosition(position: number) {
    return opening ? 1 - position : position;
  }

  function add(element: HTMLElement, frames: Keyframe[]) {
    const animation = element.animate(frames, { duration: TIMELINE, fill: 'both' });
    animations.push(animation);
    animation.addEventListener('cancel', () => {
      if (!disposed) onInterrupted();
    });
    animation.pause();
    animation.currentTime = timelinePosition(initialProgress) * TIMELINE;
  }

  function destroy() {
    disposed = true;
    for (const animation of animations) animation.cancel();
    if (!opening) {
      clip.classList.remove('is-morphing');
      clip.style.removeProperty('--settings-anchor-clip');
      clip.style.removeProperty('--settings-anchor-inset');
      clip.style.removeProperty('--settings-anchor-radius');
      clip.style.removeProperty('--settings-anchor-surround-clip');
    }
  }

  try {
    if (!opening) {
      // 只在入口卡片的原位置透出概览，其余收缩区域保持不透明。
      clip.style.setProperty('--settings-anchor-clip', anchor.clipPath);
      clip.style.setProperty('--settings-anchor-inset', anchor.inset);
      clip.style.setProperty('--settings-anchor-radius', anchor.radius);
      clip.style.setProperty('--settings-anchor-surround-clip', buildSettingsSurroundClip(anchor.inset));
      clip.classList.add('is-morphing');
    }
    // 让进场效果自身的第 0 帧对应挂载状态，避免合成线程先采样全屏末帧。
    add(clip, opening ? [
      { clipPath: anchor.clipPath, easing: openEase, offset: 0 },
      { clipPath: FULL_CLIP, offset: 0.94 }, { clipPath: FULL_CLIP, offset: 1 }
    ] : [{ clipPath: FULL_CLIP, easing: closeEase }, { clipPath: anchor.clipPath }]);
    add(surface, opening ? [
      { opacity: 0, offset: 0 }, { opacity: 1, offset: 0.35 }, { opacity: 1, offset: 1 }
    ] : [
      { opacity: 1, offset: 0 }, { opacity: 1, offset: 0.32 }, { opacity: 0.52, offset: 0.365 },
      { opacity: 0, offset: 0.8 }, { opacity: 0, offset: 1 }
    ]);
    add(detail, opening ? [
      { opacity: 0, visibility: 'hidden', offset: 0 }, { opacity: 0, visibility: 'hidden', offset: 0.35 },
      { opacity: 1, visibility: 'visible', offset: 0.82 }, { opacity: 1, visibility: 'visible', offset: 1 }
    ] : [
      { opacity: 1, offset: 0 }, { opacity: 1, offset: 0.04 },
      { opacity: 0.3, offset: 0.3 }, { opacity: 0, offset: 0.35 }, { opacity: 0, offset: 1 }
    ]);
    add(detail, opening ? [
      { transform: anchor.transform, offset: 0, easing: openEase },
      { transform: IDENTITY, offset: 0.96 }, { transform: IDENTITY, offset: 1 }
    ] : [
      { transform: IDENTITY, offset: 0 },
      { transform: IDENTITY, offset: 0.04, easing: closeEase },
      { transform: anchor.transform, offset: 1 }
    ]);
  } catch {
    destroy();
    return null;
  }

  function progress() {
    return timelinePosition(Number(animations[0].currentTime ?? 0) / TIMELINE);
  }

  function seek(position: number) {
    for (const animation of animations) animation.currentTime = timelinePosition(position) * TIMELINE;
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
    playTo(target: 0 | 1, done: () => void, settleDuration?: number) {
      const version = ++settlement;
      const position = progress();
      const distance = target - position;
      if (Math.abs(distance) < 0.001) {
        seek(target);
        done();
        return;
      }
      const duration = settleDuration ?? Math.abs(distance) * (target === 0 ? openDuration : closeDuration);
      const start = timelinePosition(position) * TIMELINE;
      const rate = (timelinePosition(target) * TIMELINE - start) / duration;
      try {
        const now = document.timeline.currentTime;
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
