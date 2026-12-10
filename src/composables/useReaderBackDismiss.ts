/* ============================================================================
   HOMURA · 阅读器预见式返回
   ----------------------------------------------------------------------------
   Android 14+ 直接消费系统 BackEvent.progress / swipeEdge，逐帧写 CSS 变量，
   与全面屏返回的边缘形变指示器共用进度源；其他环境保留 pointer 手势回退。
   全过程不触发 Vue 响应式重渲染。
   ========================================================================== */

import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { registerReaderBackHandler, type NativeBackEvent } from './useAndroidBackExit.ts';

const COMMIT_RATIO = 0.28;
const FLING_VELOCITY = 0.52;
const MIN_FLING_DISTANCE = 24;
export const READER_BACK_SETTLE_DURATION = 300;
const SETTLE_DURATION = READER_BACK_SETTLE_DURATION;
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
  closeSettings: () => void;
  closeToc: () => void;
  closeFontMenu?: () => void;
  closeReaderBookDetail?: () => void;
  closeImagePreview?: () => void;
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
  reader: ReaderLike, ui: UiLike, opening = () => false, cancelOpening = () => {}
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

  function applyProgress(progress: number, direction = activeDirection) {
    const p = clamp(progress, 0, 1);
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

  function settle(commit: boolean) {
    if (settling) return;
    settling = true;
    readerDismissing.value = commit;
    const token = ++settleToken;
    const reduceMotion = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      resetVisuals();
      if (commit) reader.closeReader();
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
        reader.closeReader();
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
        document.documentElement.classList.add('reader-back-active');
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
    settle(commit);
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
    if (opening()) { cancelOpening(); return; }
    activeDirection = 1;
    settle(true);
  }

  function hasOpenDrawer() {
    return ui.readerDrawerOpen;
  }

  function closeOpenDrawer() {
    if (ui.readerBookDetailOpen) ui.closeReaderBookDetail?.();
    else if (ui.imagePreview) ui.closeImagePreview?.();
    else if (ui.fontMenuOpen) ui.closeFontMenu?.();
    else if (ui.settingsOpen) ui.closeSettings();
    else if (ui.tocOpen) ui.closeToc();
  }

  function onNativeBackEvent(event: NativeBackEvent) {
    if (!reader.currentBook) return;
    const phase = event && event.phase;
    if (opening()) {
      if (phase === 'invoked') cancelOpening();
      return;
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
      document.documentElement.classList.remove('reader-back-settling');
      document.documentElement.classList.add('reader-back-active');
      if (visualsDirty) applyProgress(0, activeDirection);
      return;
    }

    if (phase === 'progressed') {
      if (nativeMode !== 'reader') return;
      activeDirection = READER_BACK_DIRECTION;
      applyProgress(Number(event.progress) || 0, activeDirection);
      return;
    }

    if (phase === 'cancelled') {
      nativeMode = null;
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
      activeDirection = 1;
    }
    nativeMode = null;
    settle(true);
  }

  function onFallbackBack() {
    if (!reader.currentBook) return;
    if (hasOpenDrawer()) {
      closeOpenDrawer();
      return;
    }
    dismissWithPredictiveBack();
  }

  watch(
    () => reader.currentBook,
    () => {
      nativeMode = null;
      settleToken++;
      gesture = null;
      readerDismissing.value = false;
      settling = false;
      resetVisuals();
    }
  );

  // 应用级返回监听始终存在，低版本及原生回调失效时由它转发到阅读器。
  const unregisterReaderBackHandler = registerReaderBackHandler(onFallbackBack, onNativeBackEvent);

  onBeforeUnmount(() => {
    settleToken++;
    unregisterReaderBackHandler();
    cancelAnimationFrame(frameId);
    document.documentElement.classList.remove('reader-back-active', 'reader-back-settling');
  });

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onPointerLostCapture,
    dismissWithPredictiveBack,
    readerDismissing
  };
}
