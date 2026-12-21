/* ============================================================================
   HOMURA · 阅读器预见式返回
   ----------------------------------------------------------------------------
   复用容器形变退场管线（createSettingsTransition），但注入阅读器专属的临界阻尼
   物理弹簧参数（READER_CLOSE_SPRING / READER_OPEN_SPRING，与设置页解耦），
   在有可见书卡锚点时收缩回书架卡片，并同步驱动 Android 14+ 预见式返回与指针
   边缘滑返；若目标卡片不在视口内或环境不支持，则回退至横滑退场方案。
   全过程不触发 Vue 响应式重渲染。
   ========================================================================== */

import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { registerReaderBackHandler, type NativeBackEvent } from './useAndroidBackExit.ts';
import { createSettingsTransition, scalePredictiveBackProgress } from './useSettingsTransition.ts';
import {
  READER_CLOSE_DURATION,
  READER_CLOSE_EASE,
  READER_CLOSE_EASE_FALLBACK,
  READER_OPEN_DURATION,
  READER_OPEN_EASE,
  READER_OPEN_EASE_FALLBACK
} from '../services/readerTransition.ts';

const COMMIT_RATIO = 0.28;
const FLING_VELOCITY = 0.52;
const MIN_FLING_DISTANCE = 24;
export const READER_BACK_SETTLE_DURATION = 300;
const SETTLE_DURATION = READER_BACK_SETTLE_DURATION;
const MORPH_GESTURE_SETTLE_DURATION = 180;
const READER_SCALE_DELTA = 0.055;
const READER_RADIUS = 26;
const LIBRARY_MAX_OFFSET = 28;
const SCRIM_OPACITY = 1;
const READER_BACK_DIRECTION = 1;
const READER_BACK_CSS_VARS = [
  '--homura-back-reader-x',
  '--homura-back-reader-scale',
  '--homura-back-reader-radius',
  '--homura-back-library-x',
  '--homura-back-scrim-opacity'
] as const;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function measureCardAnchor(card: HTMLElement | null) {
  if (!card?.isConnected) return null;
  const rect = card.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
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
    clipPath: `inset(${inset} round ${radius})`,
    transform: `translate3d(${x}px, ${y}px, 0px)`
  };
}

export function applyReaderBackProgress(progress: number, direction = READER_BACK_DIRECTION) {
  const p = clamp(progress, 0, 1);
  const width = window.innerWidth || 375;
  const side = direction < 0 ? -1 : 1;
  const rootStyle = document.documentElement.style;

  rootStyle.setProperty('--homura-back-reader-x', `${side * p * width}px`);
  rootStyle.setProperty('--homura-back-reader-scale', `${1 - READER_SCALE_DELTA * p}`);
  rootStyle.setProperty('--homura-back-reader-radius', `${READER_RADIUS * p}px`);
  rootStyle.setProperty(
    '--homura-back-library-x',
    `${side * Math.min(LIBRARY_MAX_OFFSET, width * 0.06) * (1 - p)}px`
  );
  rootStyle.setProperty('--homura-back-scrim-opacity', `${SCRIM_OPACITY * (1 - p)}`);
  return p > 0;
}

export function resetReaderBackVisuals() {
  const root = document.documentElement;
  root.classList.remove('reader-back-active', 'reader-back-settling');
  for (const name of READER_BACK_CSS_VARS) {
    root.style.removeProperty(name);
  }
}

export function createReaderBackExit() {
  const dismissing = ref(false);
  let token = 0;
  let timer = 0;

  function cancel() {
    token++;
    if (timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
    if (dismissing.value) {
      dismissing.value = false;
      resetReaderBackVisuals();
    }
  }

  function start(onBeforeStart: () => void, onCommit: () => void) {
    if (dismissing.value) return;
    onBeforeStart();
    const reduceMotion = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      resetReaderBackVisuals();
      onCommit();
      return;
    }

    dismissing.value = true;
    const current = ++token;
    document.documentElement.classList.remove('reader-back-active');
    document.documentElement.classList.add('reader-back-settling');
    applyReaderBackProgress(1, READER_BACK_DIRECTION);

    timer = window.setTimeout(async () => {
      timer = 0;
      if (current !== token) return;
      onCommit();
      await nextTick();
      if (current !== token) return;
      resetReaderBackVisuals();
      dismissing.value = false;
    }, READER_BACK_SETTLE_DURATION);
  }

  return { dismissing, start, cancel };
}

interface ReaderLike {
  currentBook: unknown;
  closeReader: () => void;
}
interface UiLike {
  readerDrawerOpen: boolean;
  settingsOpen: boolean;
  tocOpen: boolean;
  fontMenuOpen?: boolean;
  readerBookDetailOpen?: boolean;
  imagePreview?: unknown;
  footnotePreview?: unknown;
  closeSettings: () => void;
  closeToc: () => void;
  closeFontMenu?: () => void;
  closeReaderBookDetail?: () => void;
  closeImagePreview?: () => void;
  closeFootnotePreview?: () => void;
}
export interface ReaderMorphDismissOptions {
  getClipEl: () => HTMLElement | null;
  getSurfaceEl: () => HTMLElement | null;
  getContentEl: () => HTMLElement | null;
  resolveAnchorEl: (bookId: string) => HTMLElement | null;
  settleOpening?: () => boolean;
}
interface BackGesture {
  pointerId: number;
  startX: number;
  startY: number;
  startTime: number;
  lastX: number;
  lastTime: number;
  axis: 'x' | null;
  active: boolean;
}
export function useReaderBackDismiss(
  reader: ReaderLike,
  ui: UiLike,
  opening = () => false,
  cancelOpening = () => {},
  morph?: ReaderMorphDismissOptions
) {
  let gesture: BackGesture | null = null;
  let settling = false;
  const readerDismissing = ref(false);
  let settleToken = 0;
  let frameId = 0;
  let pendingProgress = 0;
  let pendingDirection = 1;
  let activeDirection = 1;
  let nativeMode: string | null = null;
  let visualsDirty = false;
  let morphMotion: ReturnType<typeof createSettingsTransition> = null;
  let morphGestureStart: number | null = null;
  let morphStartFrameId = 0;
  let openingSettled = false;

  function isOpeningActive() {
    if (!opening()) {
      openingSettled = false;
      return false;
    }
    return !openingSettled;
  }

  function trySettleOpening() {
    if (!isOpeningActive()) return true;
    if (!morph?.settleOpening?.()) return false;
    openingSettled = true;
    return true;
  }

  function cleanupMorph() {
    if (morphStartFrameId) {
      cancelAnimationFrame(morphStartFrameId);
      morphStartFrameId = 0;
    }
    morphMotion?.destroy();
    morphMotion = null;
    morphGestureStart = null;
    document.documentElement.classList.remove('reader-morph-dismissing');
  }

  let morphInterruptCommit: (() => void) | null = null;

  function startMorphMotion(anchorElOverride?: HTMLElement | null, onCommitOverride?: () => void) {
    if (morphMotion) return morphMotion;
    if (!morph) return null;
    const bookId = (reader.currentBook as { id?: string } | null)?.id;
    if (!bookId) return null;
    const clipEl = morph.getClipEl();
    const surfaceEl = morph.getSurfaceEl();
    const contentEl = morph.getContentEl();
    if (!clipEl || !surfaceEl || !contentEl) return null;

    // 先解除底层书架平移与遮罩，确保测得的书卡锚点与最终落位完全一致。
    document.documentElement.classList.add('reader-morph-dismissing');
    const targetEl = anchorElOverride !== undefined ? anchorElOverride : morph.resolveAnchorEl(bookId);
    const anchor = measureCardAnchor(targetEl);
    if (!anchor) {
      document.documentElement.classList.remove('reader-morph-dismissing');
      return null;
    }

    morphInterruptCommit = onCommitOverride ?? null;
    const created = createSettingsTransition(clipEl, surfaceEl, contentEl, anchor, 0, () => {
      if (morphMotion !== created) return;
      const wasDismissing = readerDismissing.value;
      const commitFn = morphInterruptCommit;
      morphInterruptCommit = null;
      cleanupMorph();
      if (wasDismissing) {
        if (commitFn) commitFn();
        else reader.closeReader();
      }
      readerDismissing.value = false;
      settling = false;
    }, false, {
      openDuration: READER_OPEN_DURATION,
      closeDuration: READER_CLOSE_DURATION,
      openEase: READER_OPEN_EASE,
      closeEase: READER_CLOSE_EASE,
      openFallback: READER_OPEN_EASE_FALLBACK,
      closeFallback: READER_CLOSE_EASE_FALLBACK
    });
    if (!created) {
      morphInterruptCommit = null;
      document.documentElement.classList.remove('reader-morph-dismissing');
      return null;
    }
    morphMotion = created;
    return morphMotion;
  }

  function applyProgress(progress: number, direction = activeDirection) {
    const p = clamp(progress, 0, 1);
    if (morphMotion) {
      morphMotion.seek(scalePredictiveBackProgress(p, morphGestureStart ?? 0));
      return;
    }
    if (p === 0 && !visualsDirty) return;
    visualsDirty = applyReaderBackProgress(p, direction);
  }

  function queueProgress(progress: number, direction = activeDirection) {
    pendingProgress = progress;
    pendingDirection = direction;
    if (frameId) return;
    frameId = requestAnimationFrame(() => {
      frameId = 0;
      applyProgress(pendingProgress, pendingDirection);
    });
  }

  function resetVisuals() {
    cancelAnimationFrame(frameId);
    frameId = 0;
    pendingProgress = 0;
    pendingDirection = 1;
    activeDirection = 1;
    visualsDirty = false;
    cleanupMorph();
    resetReaderBackVisuals();
  }

  function releasePointer(e: PointerEvent) {
    const target = e.currentTarget as Element | null;
    if (target && target.releasePointerCapture) {
      try {
        target.releasePointerCapture(e.pointerId);
      } catch (err) {}
    }
  }

  function clearGesture(e: PointerEvent | null) {
    if (e) releasePointer(e);
    gesture = null;
  }

  function settleMorph(commit: boolean, settleDuration?: number, deferStartFrame = false, onCommitOverride?: () => void) {
    if (settling) return;
    const active = morphMotion;
    if (!active) {
      settle(commit, onCommitOverride);
      return;
    }
    settling = true;
    readerDismissing.value = commit;
    const token = ++settleToken;
    cancelAnimationFrame(frameId);
    frameId = 0;
    if (morphStartFrameId) {
      cancelAnimationFrame(morphStartFrameId);
      morphStartFrameId = 0;
    }
    morphGestureStart = null;

    const finish = async () => {
      if (token !== settleToken) return;
      morphInterruptCommit = null;
      if (commit) {
        if (onCommitOverride) onCommitOverride();
        else reader.closeReader();
        await nextTick();
      }
      if (token !== settleToken) return;
      cleanupMorph();
      readerDismissing.value = false;
      settling = false;
    };

    const startPlay = () => {
      morphStartFrameId = 0;
      if (token !== settleToken || morphMotion !== active) return;
      active.playTo(commit ? 1 : 0, () => { void finish(); }, settleDuration);
    };

    // 非跟手点击关书时先跨过 1 帧让浏览器完成合成层预热，消除首次关书首帧冷启动掉帧。
    if (deferStartFrame && typeof requestAnimationFrame === 'function') {
      morphStartFrameId = requestAnimationFrame(startPlay);
      return;
    }
    startPlay();
  }

  function settle(commit: boolean, onCommitOverride?: () => void) {
    if (settling) return;
    settling = true;
    readerDismissing.value = commit;
    const token = ++settleToken;
    const reduceMotion = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      resetVisuals();
      if (commit) {
        if (onCommitOverride) onCommitOverride();
        else reader.closeReader();
      }
      readerDismissing.value = false;
      settling = false;
      return;
    }

    cancelAnimationFrame(frameId);
    frameId = 0;
    document.documentElement.classList.remove('reader-back-active');
    document.documentElement.classList.add('reader-back-settling');
    applyProgress(commit ? 1 : 0, activeDirection);

    window.setTimeout(async () => {
      if (token !== settleToken) return;
      if (commit) {
        if (onCommitOverride) onCommitOverride();
        else reader.closeReader();
        await nextTick();
      }
      if (token !== settleToken) return;
      resetVisuals();
      readerDismissing.value = false;
      settling = false;
    }, SETTLE_DURATION);
  }

  function onPointerDown(e: PointerEvent) {
    if (settling || !reader.currentBook || ui.readerDrawerOpen) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    activeDirection = 1;
    gesture = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startTime: performance.now(),
      lastX: e.clientX,
      lastTime: performance.now(),
      axis: null,
      active: false
    };
    try {
      (e.currentTarget as Element | null)?.setPointerCapture(e.pointerId);
    } catch (err) {}
    e.stopPropagation();
  }

  function onPointerMove(e: PointerEvent) {
    if (!gesture || e.pointerId !== gesture.pointerId) return;

    const dx = e.clientX - gesture.startX;
    const dy = e.clientY - gesture.startY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    if (!gesture.axis && (absX > 6 || absY > 6)) {
      if (dx > 0 && absX > absY * 1.15) {
        gesture.axis = 'x';
        gesture.active = true;
        const started = startMorphMotion();
        if (started) {
          morphGestureStart = started.pause();
        } else {
          document.documentElement.classList.add('reader-back-active');
        }
      } else if (absY > absX) {
        // 纵向滑动交还给条漫原生滚动
        clearGesture(e);
        return;
      }
    }
    if (gesture.axis !== 'x') return;

    e.preventDefault();
    e.stopPropagation();
    gesture.lastX = e.clientX;
    gesture.lastTime = performance.now();
    queueProgress(dx / (window.innerWidth || 375));
  }

  function finishGesture(e: PointerEvent, cancelled = false) {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    const current = gesture;
    clearGesture(e);

    if (!current.active) return;
    const dx = current.lastX - current.startX;
    const elapsed = Math.max(1, current.lastTime - current.startTime);
    const velocity = dx / elapsed;
    const progress = dx / (window.innerWidth || 375);
    const commit = !cancelled && (
      progress >= COMMIT_RATIO
      || (velocity >= FLING_VELOCITY && dx >= MIN_FLING_DISTANCE)
    );

    e.preventDefault();
    e.stopPropagation();
    if (morphMotion) {
      settleMorph(commit);
    } else {
      settle(commit);
    }
  }

  function onPointerUp(e: PointerEvent) {
    finishGesture(e);
  }

  function onPointerCancel(e: PointerEvent) {
    finishGesture(e, true);
  }

  function onPointerLostCapture(e: PointerEvent) {
    if (gesture && e.pointerId === gesture.pointerId) finishGesture(e, true);
  }

  function dismissWithPredictiveBack() {
    if (!reader.currentBook || settling) return;
    if (!trySettleOpening()) { cancelOpening(); return; }
    const reduceMotion = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      resetVisuals();
      reader.closeReader();
      return;
    }
    activeDirection = 1;
    if (startMorphMotion()) {
      settleMorph(true, undefined, true);
      return;
    }
    settle(true);
  }

  // 用于从阅读器切入书本详情页：复用标准关书弹簧回缩进目标封面，结束后只隐藏保活。
  function dismissToAnchor(anchorEl: HTMLElement | null, onCommit: () => void) {
    if (!reader.currentBook || settling) return false;
    if (!trySettleOpening()) return false;
    const reduceMotion = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      resetVisuals();
      onCommit();
      return true;
    }
    activeDirection = 1;
    if (startMorphMotion(anchorEl, onCommit)) {
      settleMorph(true, undefined, true, onCommit);
      return true;
    }
    settle(true, onCommit);
    return true;
  }

  function hasOpenDrawer() {
    return ui.readerDrawerOpen || Boolean(ui.footnotePreview);
  }

  function closeOpenDrawer() {
    if (ui.readerBookDetailOpen) ui.closeReaderBookDetail?.();
    else if (ui.imagePreview) ui.closeImagePreview?.();
    else if (ui.footnotePreview) ui.closeFootnotePreview?.();
    else if (ui.fontMenuOpen) ui.closeFontMenu?.();
    else if (ui.settingsOpen) ui.closeSettings();
    else if (ui.tocOpen) ui.closeToc();
  }

  function onNativeBackEvent(event: NativeBackEvent) {
    if (!reader.currentBook) return;
    const phase = event && event.phase;
    if (isOpeningActive()) {
      if ((phase === 'started' || phase === 'invoked') && trySettleOpening()) {
        // 揭幕已进入展开态，收敛开屏层后交由正常退场形变接管。
      } else {
        if (phase === 'invoked') cancelOpening();
        return;
      }
    }

    if (phase === 'started') {
      if (settling) {
        if (readerDismissing.value) return;
        settleToken++;
        settling = false;
        document.documentElement.classList.remove('reader-back-settling');
      }
      // 左右全面屏返回统一向右退场，保持从两侧触发时的视觉方向一致。
      activeDirection = READER_BACK_DIRECTION;
      if (hasOpenDrawer()) {
        nativeMode = 'drawer';
        return;
      }

      nativeMode = 'reader';
      settleToken++;
      cancelAnimationFrame(frameId);
      frameId = 0;
      const started = morphMotion ?? startMorphMotion();
      if (started) {
        morphGestureStart = started.pause();
        return;
      }
      document.documentElement.classList.remove('reader-back-settling');
      document.documentElement.classList.add('reader-back-active');
      if (visualsDirty) applyProgress(0, activeDirection);
      return;
    }

    if (phase === 'progressed') {
      if (nativeMode !== 'reader') return;
      activeDirection = READER_BACK_DIRECTION;
      const progress = Number(event.progress) || 0;
      applyProgress(morphMotion ? progress : Math.min(0.35, progress), activeDirection);
      return;
    }

    if (phase === 'cancelled') {
      nativeMode = null;
      if (morphMotion) {
        settleMorph(false);
        return;
      }
      readerDismissing.value = false;
      resetVisuals();
      return;
    }

    if (phase !== 'invoked') return;
    if (nativeMode === 'drawer') {
      nativeMode = null;
      closeOpenDrawer();
      return;
    }
    if (nativeMode !== 'reader') {
      if (hasOpenDrawer()) {
        closeOpenDrawer();
        return;
      }
      dismissWithPredictiveBack();
      return;
    }
    nativeMode = null;
    if (morphMotion) {
      settleMorph(true, MORPH_GESTURE_SETTLE_DURATION);
    } else {
      settle(true);
    }
  }

  function onFallbackBack() {
    if (!reader.currentBook) return;
    if (hasOpenDrawer()) {
      closeOpenDrawer();
      return;
    }
    dismissWithPredictiveBack();
  }

  function onWindowResize() {
    if (!morphMotion) return;
    settleToken++;
    const wasDismissing = readerDismissing.value;
    cleanupMorph();
    if (wasDismissing) reader.closeReader();
    readerDismissing.value = false;
    settling = false;
  }

  watch(
    () => reader.currentBook,
    () => {
      nativeMode = null;
      openingSettled = false;
      settleToken++;
      gesture = null;
      readerDismissing.value = false;
      settling = false;
      resetVisuals();
    }
  );

  window.addEventListener('resize', onWindowResize);

  // 应用级返回监听始终存在，低版本及原生回调失效时由它转发到阅读器。
  const unregisterReaderBackHandler = registerReaderBackHandler(onFallbackBack, onNativeBackEvent);

  onBeforeUnmount(() => {
    settleToken++;
    window.removeEventListener('resize', onWindowResize);
    unregisterReaderBackHandler();
    cancelAnimationFrame(frameId);
    cleanupMorph();
    document.documentElement.classList.remove('reader-back-active', 'reader-back-settling');
  });

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onPointerLostCapture,
    dismissWithPredictiveBack,
    dismissToAnchor,
    onNativeBackEvent,
    readerDismissing
  };
}
