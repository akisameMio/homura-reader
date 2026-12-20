/* ============================================================================
   HOMURA · Detail Surface（书本 / 系列详情页容器形变与导航生命周期）
   ----------------------------------------------------------------------------
   统一收口 BookDetailView 与 CollectionDetailView 共享的容器形变、封面飞行同步、
   封面保活、浏览器历史栈（含 600ms 超时兜底）、Android 预见式返回四阶段以及
   视口滚动锁定与卸载清理。
   重对象（DOM 节点、Animation、coverFlight、定时器）均保持普通变量，严禁进深度响应式。
   ========================================================================== */

import {
  getCurrentInstance,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type Ref,
  type ShallowRef
} from 'vue';
import { retainBookCover } from '../services/bookCover.ts';
import { isAndroid } from '../services/platform.ts';
import { playSharedCoverFlight } from '../services/readerTransition.ts';
import type { NativeBackEvent } from './useAndroidBackExit.ts';
import {
  DETAIL_CLOSE_DURATION,
  DETAIL_CLOSE_EASE,
  DETAIL_COVER_SHADOW_ANDROID,
  DETAIL_COVER_SHADOW_DESKTOP,
  DETAIL_OPEN_DURATION,
  DETAIL_OPEN_EASE,
  createDetailFallbackTransition,
  createDetailTransition,
  isCompactDetailAnchor,
  isHeroCoverVisible,
  measureDetailAnchor,
  resolveDetailBackLayer,
  type DetailAnchor,
  type DetailTransitionController
} from './useDetailTransition.ts';
import { scalePredictiveBackProgress } from './useSettingsTransition.ts';

type MaybeElRef<T extends HTMLElement = HTMLElement> = Ref<T | null> | ShallowRef<T | null>;

export interface DetailSurfaceRefs {
  layerEl: MaybeElRef;
  scrimEl: MaybeElRef;
  clipFrameEl: MaybeElRef;
  clipEl: MaybeElRef;
  surfaceEl: MaybeElRef;
  pageEl: MaybeElRef;
  heroCoverEl: MaybeElRef;
  backEl: MaybeElRef<HTMLButtonElement>;
}

export interface DetailSurfacePorts {
  createTransition: typeof createDetailTransition;
  createFallbackTransition: typeof createDetailFallbackTransition;
  measureAnchor: typeof measureDetailAnchor;
  isHeroCoverVisible: typeof isHeroCoverVisible;
  isCompactAnchor: typeof isCompactDetailAnchor;
  resolveBackLayer: typeof resolveDetailBackLayer;
  playCoverFlight: typeof playSharedCoverFlight;
  retainCover: typeof retainBookCover;
  scalePredictiveBack: typeof scalePredictiveBackProgress;
  isAndroid: () => boolean;
  backTimeoutMs: number;
}

const defaultPorts: DetailSurfacePorts = {
  createTransition: createDetailTransition,
  createFallbackTransition: createDetailFallbackTransition,
  measureAnchor: measureDetailAnchor,
  isHeroCoverVisible,
  isCompactAnchor: isCompactDetailAnchor,
  resolveBackLayer: resolveDetailBackLayer,
  playCoverFlight: playSharedCoverFlight,
  retainCover: retainBookCover,
  scalePredictiveBack: scalePredictiveBackProgress,
  isAndroid: () => isAndroid,
  backTimeoutMs: 600
};

export interface DetailSurfaceOptions {
  refs: DetailSurfaceRefs;
  historyKey: string;
  historyPushWarn?: string;
  historyBackWarn?: string;
  historyClearWarn?: string;
  historyReplaceWarn?: string;
  scrollLockClass: string;
  isCompact: Ref<boolean>;
  isBlocked: () => boolean;
  isBusy: () => boolean;
  isActive: () => boolean;
  isScrollLocked?: () => boolean;
  getActiveId: () => string | null;
  getCoverUrl: () => string | null;
  isNested?: () => boolean;
  getGhosts?: () => HTMLElement[];
  supportCompactAnchor?: boolean;
  canStartPredictiveBack?: () => boolean;
  hasParentNavigation?: () => boolean;
  canDismissWhenBackIdle?: () => boolean;
  onBeforeEnter: (id: string) => void;
  onAfterEnterTick?: (id: string) => void;
  onDetailChange?: (open: boolean) => void;
  onFlightStart?: (cardCover: HTMLElement) => void;
  onFlightEnd?: () => void;
  onBeforeDismissBack?: () => boolean;
  onBeforeGestureStart?: () => void;
  onBeforeClose?: () => void;
  onClosed: () => void;
  onBackFallback?: () => boolean;
  onHistoryRestore: (historyId: string | null) => void;
  ports?: Partial<DetailSurfacePorts>;
}

export function useDetailSurface(options: DetailSurfaceOptions) {
  const { refs } = options;
  const ports: DetailSurfacePorts = { ...defaultPorts, ...options.ports };

  const preparing = ref(false);
  const settled = ref(false);
  const returning = ref(false);
  const heldCover = shallowRef<string | null>(null);

  // 重对象与动画状态保持普通变量，避免触发 Vue 深度代理。
  let origin: HTMLElement | null = null;
  let trigger: HTMLElement | null = null;
  let motion: DetailTransitionController | null = null;
  let coverFlight: ReturnType<typeof playSharedCoverFlight> = null;
  let releaseFlightCover: (() => void) | undefined;
  let openFrameId = 0;
  let afterReturn: (() => void) | undefined;
  let backRequested = false;
  let backTimer: number | undefined;
  let gestureStart: number | null = null;
  let releaseHeldCover: (() => void) | undefined;
  let mounted = false;

  function timelineNow() {
    return typeof document.timeline?.currentTime === 'number' ? document.timeline.currentTime : undefined;
  }

  function cancelOpenFrame() {
    if (!openFrameId) return;
    window.cancelAnimationFrame(openFrameId);
    openFrameId = 0;
  }

  function holdCover() {
    const url = options.getCoverUrl();
    if (!url || releaseHeldCover) return;
    heldCover.value = url;
    releaseHeldCover = ports.retainCover(heldCover.value);
  }

  function clearHeldCover() {
    heldCover.value = null;
    releaseHeldCover?.();
    releaseHeldCover = undefined;
  }

  function readHistoryId(state: unknown = window.history.state): string | null {
    if (!state || typeof state !== 'object') return null;
    const value = (state as Record<string, unknown>)[options.historyKey];
    return typeof value === 'string' ? value : null;
  }

  function pushHistoryId(id: string) {
    try {
      window.history.pushState({ ...window.history.state, [options.historyKey]: id }, '');
    } catch (error) {
      console.warn(options.historyPushWarn ?? '[HOMURA] 写入详情历史失败', error);
    }
  }

  function replaceHistoryId(id: string) {
    try {
      window.history.replaceState({ ...window.history.state, [options.historyKey]: id }, '');
    } catch (error) {
      console.warn(options.historyReplaceWarn ?? '[HOMURA] 更新详情历史失败', error);
    }
  }

  function clearHistoryState() {
    const state = { ...window.history.state } as Record<string, unknown>;
    delete state[options.historyKey];
    try {
      window.history.replaceState(state, '');
    } catch (error) {
      console.warn(options.historyClearWarn ?? '[HOMURA] 清除详情历史失败', error);
    }
  }

  function measure(): DetailAnchor | null {
    return ports.measureAnchor(origin?.isConnected ? origin : null);
  }

  function stopCoverFlight() {
    cancelOpenFrame();
    coverFlight?.cancel();
    coverFlight = null;
    releaseFlightCover?.();
    releaseFlightCover = undefined;
    options.onFlightEnd?.();
  }

  function launchCoverFlight(
    direction: 'open' | 'close',
    targetRect?: DOMRect | null,
    flightOptions?: { paused?: boolean; startTime?: number; duration?: number }
  ) {
    stopCoverFlight();
    const layer = refs.layerEl.value;
    const cardCover = origin?.isConnected ? origin : null;
    const detailCover = refs.heroCoverEl.value;
    if (!layer || !cardCover || !detailCover) return;

    const shadowBox = ports.isAndroid() ? DETAIL_COVER_SHADOW_ANDROID : DETAIL_COVER_SHADOW_DESKTOP;

    if (direction === 'open') {
      const fromRect = cardCover.getBoundingClientRect();
      const toRect = targetRect ?? detailCover.getBoundingClientRect();
      if (!fromRect.width || !fromRect.height || !toRect.width || !toRect.height) return;
      const flying = ports.playCoverFlight({
        source: cardCover,
        target: detailCover,
        layer,
        overlaySource: cardCover,
        overlayDirection: 'out',
        fromRect,
        toRect,
        duration: flightOptions?.duration ?? DETAIL_OPEN_DURATION,
        easing: DETAIL_OPEN_EASE,
        shadowBox,
        shadowOpacityFrom: 0,
        shadowOpacityTo: 1,
        placeholder: 'source',
        paused: flightOptions?.paused,
        startTime: flightOptions?.startTime
      });
      if (!flying) return;
      options.onFlightStart?.(cardCover);
      const img = detailCover.querySelector('img');
      releaseFlightCover = ports.retainCover(img?.currentSrc || img?.src || options.getCoverUrl());
      coverFlight = flying;
      void flying.finished.finally(() => {
        if (coverFlight === flying) {
          coverFlight = null;
          releaseFlightCover?.();
          releaseFlightCover = undefined;
          options.onFlightEnd?.();
        }
      });
      return;
    }

    const fromRect = detailCover.getBoundingClientRect();
    const toRect = cardCover.getBoundingClientRect();
    const viewportHeight = Math.max(window.innerHeight, document.documentElement.clientHeight);
    if (fromRect.bottom <= 0 || fromRect.top >= viewportHeight || !toRect.width || !toRect.height) return;
    const compactTarget = options.supportCompactAnchor ? ports.isCompactAnchor(cardCover) : false;
    const coverlessCompact = compactTarget && !cardCover.querySelector('img');
    const flying = ports.playCoverFlight({
      source: detailCover,
      target: cardCover,
      layer,
      cloneElement: detailCover,
      overlaySource: cardCover,
      overlayDirection: 'in',
      fromRect,
      toRect,
      duration: flightOptions?.duration ?? DETAIL_CLOSE_DURATION,
      easing: DETAIL_CLOSE_EASE,
      shadowBox,
      shadowOpacityFrom: 1,
      shadowOpacityTo: 0,
      ...(options.supportCompactAnchor ? {
        shadowFadeEnd: compactTarget ? 0.45 : undefined,
        placeholder: coverlessCompact ? undefined : 'target' as const,
        fadeOutOnLand: coverlessCompact
      } : {
        placeholder: 'target' as const
      }),
      paused: flightOptions?.paused,
      startTime: flightOptions?.startTime
    });
    if (!flying) return;
    options.onFlightStart?.(cardCover);
    const img = detailCover.querySelector('img');
    releaseFlightCover = ports.retainCover(img?.currentSrc || img?.src || options.getCoverUrl());
    coverFlight = flying;
    void flying.finished.finally(() => {
      if (coverFlight === flying) {
        coverFlight = null;
        releaseFlightCover?.();
        releaseFlightCover = undefined;
        options.onFlightEnd?.();
      }
    });
  }

  function finishMotion() {
    cancelOpenFrame();
    const transition = motion;
    motion = null;
    const wasOpening = options.isActive() && !returning.value;
    gestureStart = null;
    preparing.value = false;
    settled.value = wasOpening;
    if (wasOpening && transition) {
      // 先让 Vue 落地可见态，再释放动画末帧，避免交接瞬间闪隐。
      void nextTick(() => {
        transition.destroy();
        if (!options.isBlocked() && options.isActive() && !returning.value) {
          refs.backEl.value?.focus({ preventScroll: true });
        }
      });
    } else {
      transition?.destroy();
    }
    if (!returning.value) return;

    stopCoverFlight();
    returning.value = false;
    window.clearTimeout(backTimer);
    backRequested = false;
    options.onClosed();
    clearHeldCover();
    origin = null;
    const focusTarget = trigger;
    trigger = null;
    options.onDetailChange?.(false);
    const navigate = afterReturn;
    afterReturn = undefined;
    if (navigate) navigate();
    else if (focusTarget?.isConnected) {
      void nextTick(() => focusTarget.focus({ preventScroll: true }));
    }
  }

  function startMotion(progress: 0 | 1, anchor = measure(), opening = false) {
    if (motion || !refs.clipEl.value || !refs.surfaceEl.value || !refs.pageEl.value) return motion;
    const activeOrigin = origin?.isConnected ? origin : null;
    const lowPower = ports.isAndroid();
    const nested = options.isNested?.() ?? false;
    const backLayer = options.isCompact.value ? null : ports.resolveBackLayer(activeOrigin, lowPower, nested);
    const ghosts = options.getGhosts?.();
    if (opening) {
      if (!anchor) return null;
      motion = ports.createTransition({
        clip: refs.clipEl.value,
        clipFrame: refs.clipFrameEl.value,
        scrim: refs.scrimEl.value,
        surface: refs.surfaceEl.value,
        detail: refs.pageEl.value,
        ...(ghosts ? { ghosts } : {}),
        backLayer,
        anchor,
        initialProgress: progress,
        onInterrupted: finishMotion,
        opening: true,
        lowPower
      });
      return motion;
    }
    const canMorphBack = !!anchor && ports.isHeroCoverVisible(refs.heroCoverEl.value);
    motion = canMorphBack
      ? ports.createTransition({
          clip: refs.clipEl.value,
          clipFrame: refs.clipFrameEl.value,
          scrim: refs.scrimEl.value,
          surface: refs.surfaceEl.value,
          detail: refs.pageEl.value,
          ...(ghosts ? { ghosts } : {}),
          backLayer,
          anchor,
          initialProgress: progress,
          onInterrupted: finishMotion,
          opening: false,
          ...(options.supportCompactAnchor ? { compactAnchor: ports.isCompactAnchor(activeOrigin) } : {}),
          lowPower
        })
      : ports.createFallbackTransition({
          clip: refs.clipEl.value,
          scrim: refs.scrimEl.value,
          backLayer,
          initialProgress: progress,
          onInterrupted: finishMotion,
          lowPower
        });
    return motion;
  }

  function enter(id: string, animate: boolean) {
    cancelOpenFrame();
    const anchor = measure();
    preparing.value = animate && !!anchor;
    settled.value = !preparing.value;
    options.onBeforeEnter(id);
    options.onDetailChange?.(true);
    void nextTick(() => {
      if (options.getActiveId() !== id || returning.value) return;
      // 在容器变换前先测量目标封面的最终落点，确保飞入精准对齐。
      const targetCoverRect = preparing.value ? refs.heroCoverEl.value?.getBoundingClientRect() ?? null : null;
      const opening = preparing.value ? startMotion(1, anchor, true) : null;
      if (opening) {
        launchCoverFlight('open', targetCoverRect, { paused: true });
        preparing.value = false;
        // 等浏览器提交首帧布局与合成层后，再按同一时间轴同步拉起容器展开与封面飞行，避免首帧卡顿吞帧。
        openFrameId = window.requestAnimationFrame(() => {
          openFrameId = 0;
          if (options.getActiveId() !== id || returning.value || motion !== opening) return;
          const syncStart = timelineNow();
          opening.playTo(0, finishMotion, undefined, syncStart);
          coverFlight?.play(syncStart);
        });
      } else {
        preparing.value = false;
        settled.value = true;
        if (!options.isBlocked()) refs.backEl.value?.focus({ preventScroll: true });
      }
      options.onAfterEnterTick?.(id);
    });
  }

  function openWithHistory(id: string, cover: HTMLElement | null, focusTarget: HTMLElement | null) {
    origin = cover;
    trigger = focusTarget;
    pushHistoryId(id);
    enter(id, true);
  }

  function closeToCover() {
    if (!options.isActive() || returning.value) return;
    cancelOpenFrame();
    const fromGesture = gestureStart !== null && !!motion;
    if (!fromGesture) {
      stopCoverFlight();
      if (motion) {
        motion.destroy();
        motion = null;
      }
    }
    options.onBeforeClose?.();
    holdCover();
    returning.value = true;
    const closing = startMotion(0);
    if (closing) {
      const currentProgress = fromGesture ? closing.pause() : 0;
      const settleDuration = fromGesture
        ? Math.max(220, Math.round(Math.max(0, 1 - currentProgress) * DETAIL_CLOSE_DURATION))
        : undefined;
      const syncStart = timelineNow();
      closing.playTo(1, finishMotion, settleDuration, syncStart);
      if (!closing.isFallback) {
        if (fromGesture && coverFlight) coverFlight.playTo(1, settleDuration, syncStart);
        else launchCoverFlight('close', undefined, { duration: settleDuration, startTime: syncStart });
      }
    } else finishMotion();
  }

  function dismissBack() {
    if (!options.isActive()) return false;
    if (options.onBeforeDismissBack?.()) return true;
    if (
      options.isBlocked()
      || options.isBusy()
      || preparing.value
      || !settled.value
      || returning.value
      || backRequested
      || (options.canDismissWhenBackIdle && !options.canDismissWhenBackIdle())
    ) return true;
    const activeId = options.getActiveId();
    if (activeId && readHistoryId() === activeId) {
      backRequested = true;
      try {
        window.history.back();
      } catch (error) {
        console.warn(options.historyBackWarn ?? '[HOMURA] 返回书架历史失败', error);
      }
      backTimer = window.setTimeout(() => {
        if (!backRequested) return;
        backRequested = false;
        if (options.onBackFallback?.()) return;
        if (readHistoryId() === options.getActiveId()) clearHistoryState();
        closeToCover();
      }, ports.backTimeoutMs);
    } else if (!options.onBackFallback?.()) {
      closeToCover();
    }
    return true;
  }

  function leaveDetail(navigate: () => void) {
    if (!options.isActive()) return false;
    if (
      options.isBusy()
      || preparing.value
      || !settled.value
      || returning.value
      || (options.canDismissWhenBackIdle && !options.canDismissWhenBackIdle())
    ) return true;
    // 先收起内层浮层/多选/编辑态，避免被 dismissBack 拦截而无法离开详情页。
    options.onBeforeClose?.();
    afterReturn = navigate;
    if (options.hasParentNavigation?.()) {
      // 嵌套子书库直接清掉当前历史键再关闭，避免只退到父书库而丢失目标导航。
      clearHistoryState();
      closeToCover();
      return true;
    }
    return dismissBack();
  }

  function restoreFromHistory() {
    window.clearTimeout(backTimer);
    backRequested = false;
    const id = readHistoryId();
    if (id && id === options.getActiveId()) {
      if (returning.value) {
        returning.value = false;
        afterReturn = undefined;
        clearHeldCover();
        motion?.playTo(0, finishMotion);
      }
      return;
    }
    options.onHistoryRestore(id);
  }

  function canUsePredictiveBack() {
    return options.isActive()
      && settled.value
      && !preparing.value
      && !options.isBlocked()
      && !options.isBusy()
      && !backRequested
      && !returning.value
      && (options.canDismissWhenBackIdle ? options.canDismissWhenBackIdle() : true)
      && (options.canStartPredictiveBack ? options.canStartPredictiveBack() : true);
  }

  function onPredictiveBack(event: NativeBackEvent) {
    if (event.phase === 'invoked') {
      dismissBack();
    } else if (canUsePredictiveBack()) {
      if (event.phase === 'started') {
        options.onBeforeGestureStart?.();
        const started = startMotion(0);
        gestureStart = started?.pause() ?? null;
        if (started && !started.isFallback && gestureStart !== null) {
          holdCover();
          launchCoverFlight('close', undefined, { paused: true });
          coverFlight?.seek(gestureStart);
        }
      } else if (event.phase === 'progressed' && gestureStart !== null) {
        const nextProgress = ports.scalePredictiveBack(event.progress ?? 0, gestureStart);
        motion?.seek(nextProgress);
        coverFlight?.seek(nextProgress);
      } else if (event.phase === 'cancelled' && gestureStart !== null) {
        const currentProgress = motion?.pause() ?? 0;
        gestureStart = null;
        const cancelDuration = Math.max(160, Math.round(currentProgress * DETAIL_OPEN_DURATION));
        const syncStart = timelineNow();
        motion?.playTo(0, () => {
          stopCoverFlight();
          clearHeldCover();
          finishMotion();
        }, cancelDuration, syncStart);
        coverFlight?.playTo(0, cancelDuration, syncStart);
      }
    }
  }

  function onWindowResize() {
    if (!options.isActive()) return;
    stopCoverFlight();
    if (motion && (settled.value === false || returning.value)) finishMotion();
  }

  function resetForOverlay() {
    stopCoverFlight();
    motion?.destroy();
    motion = null;
    gestureStart = null;
    preparing.value = false;
    returning.value = false;
    settled.value = true;
  }

  function setOrigin(el: HTMLElement | null) {
    origin = el;
  }

  function getOrigin() {
    return origin;
  }

  watch(
    () => (options.isScrollLocked ? options.isScrollLocked() : options.isActive()),
    locked => {
      document.documentElement.classList.toggle(options.scrollLockClass, locked);
    }
  );

  function mount() {
    if (mounted) return;
    mounted = true;
    window.addEventListener('popstate', restoreFromHistory);
    window.addEventListener('resize', onWindowResize);
    restoreFromHistory();
  }

  function dispose() {
    window.clearTimeout(backTimer);
    backTimer = undefined;
    backRequested = false;
    document.documentElement.classList.remove(options.scrollLockClass);
    if (mounted) {
      window.removeEventListener('popstate', restoreFromHistory);
      window.removeEventListener('resize', onWindowResize);
      mounted = false;
    }
    stopCoverFlight();
    motion?.destroy();
    motion = null;
    clearHeldCover();
  }

  if (getCurrentInstance()) {
    onMounted(mount);
    onBeforeUnmount(dispose);
  }

  return {
    preparing,
    settled,
    returning,
    heldCover,
    enter,
    openWithHistory,
    closeToCover,
    dismissBack,
    leaveDetail,
    restoreFromHistory,
    canUsePredictiveBack,
    onPredictiveBack,
    onWindowResize,
    readHistoryId,
    pushHistoryId,
    replaceHistoryId,
    clearHistoryState,
    holdCover,
    clearHeldCover,
    stopCoverFlight,
    resetForOverlay,
    setOrigin,
    getOrigin,
    mount,
    dispose
  };
}
