/* ============================================================================
   HOMURA · 书架滑动多选手势
   ----------------------------------------------------------------------------
   在多选模式下，支持鼠标按住拖划与触屏横向起手滑动来连续选中/取消选中书本与书库：
   - 基于按下瞬间的快照做区间计算 [anchor, current]，划过过快不漏选、回划自动撤销；
   - 起点未选中 -> 本次滑动批量选中；起点已选中 -> 本次滑动批量取消选中；
   - 触屏端自动区分纵向滚动与横向划选，避免拦截正常翻页滚动，激活后可自由跨行连选；
   - 拖至滚动容器上下边缘时自动平滑滚动并实时扩展选区。
   ========================================================================== */

import { onBeforeUnmount, ref } from 'vue';

export type SwipeSelectItemKind = 'book' | 'collection';

export interface SwipeSelectItem {
  kind: SwipeSelectItemKind;
  id: string;
}

export interface SwipeSelectSnapshot {
  bookIds: string[];
  collectionIds: string[];
}

export interface UseSwipeSelectOptions {
  enabled: () => boolean;
  getItems: () => SwipeSelectItem[];
  getSelected: () => SwipeSelectSnapshot;
  applySelected: (next: SwipeSelectSnapshot) => void;
  getScrollContainer?: () => HTMLElement | null;
}

const MOUSE_ACTIVATE_DISTANCE = 6;
const TOUCH_ACTIVATE_DISTANCE = 10;
const TOUCH_HORIZONTAL_RATIO = 1.15;
const AUTO_SCROLL_EDGE = 68;
const AUTO_SCROLL_MAX_SPEED = 14;

function itemKey(kind: SwipeSelectItemKind, id: string) {
  return `${kind}:${id}`;
}

function readItemFromElement(target: EventTarget | null): SwipeSelectItem | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>('[data-book-id], [data-collection-id]');
  if (!el) return null;
  if (el.dataset.bookId) return { kind: 'book', id: el.dataset.bookId };
  if (el.dataset.collectionId) return { kind: 'collection', id: el.dataset.collectionId };
  return null;
}

function findScrollParent(element: Element | null | undefined): HTMLElement | null {
  let current = element?.parentElement ?? null;
  while (current && current !== document.body) {
    const style = window.getComputedStyle(current);
    if (/(auto|scroll)/.test(style.overflowY) && current.scrollHeight > current.clientHeight) return current;
    current = current.parentElement;
  }
  return document.scrollingElement as HTMLElement | null;
}

export function useSwipeSelect(options: UseSwipeSelectOptions) {
  const swipeSelecting = ref(false);

  interface SwipeSession {
    pointerId: number;
    pointerType: string;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    active: boolean;
    anchorKey: string;
    lastIndex: number;
    targetSelected: boolean;
    baseBookIds: Set<string>;
    baseCollectionIds: Set<string>;
    scrollEl: HTMLElement | null;
  }

  let session: SwipeSession | null = null;
  let autoScrollFrame = 0;
  let autoScrollVelocity = 0;
  let swallowClick = false;
  let swallowClickTimer: number | null = null;

  function armClickGuard() {
    swallowClick = true;
    if (swallowClickTimer !== null) window.clearTimeout(swallowClickTimer);
    swallowClickTimer = window.setTimeout(() => {
      swallowClick = false;
      swallowClickTimer = null;
    }, 360);
  }

  function clearClickGuard() {
    swallowClick = false;
    if (swallowClickTimer !== null) {
      window.clearTimeout(swallowClickTimer);
      swallowClickTimer = null;
    }
  }

  function onDocumentClick(event: MouseEvent) {
    if (!swallowClick || event.detail === 0) return;
    clearClickGuard();
    event.preventDefault();
    event.stopPropagation();
  }

  function stopAutoScroll() {
    if (autoScrollFrame) window.cancelAnimationFrame(autoScrollFrame);
    autoScrollFrame = 0;
    autoScrollVelocity = 0;
  }

  function detachWindowListeners() {
    window.removeEventListener('pointermove', onWindowPointerMove);
    window.removeEventListener('pointerup', onWindowPointerEnd);
    window.removeEventListener('pointercancel', onWindowPointerEnd);
    window.removeEventListener('touchmove', onWindowTouchMove);
  }

  function applyRange(currentIndex: number) {
    if (!session) return;
    const items = options.getItems();
    if (!items.length) return;
    const anchorIndex = items.findIndex(item => itemKey(item.kind, item.id) === session!.anchorKey);
    if (anchorIndex < 0) return;

    const start = Math.min(anchorIndex, currentIndex);
    const end = Math.max(anchorIndex, currentIndex);
    const nextBooks = new Set(session.baseBookIds);
    const nextCollections = new Set(session.baseCollectionIds);

    for (let i = start; i <= end; i++) {
      const item = items[i];
      const bucket = item.kind === 'book' ? nextBooks : nextCollections;
      if (session.targetSelected) bucket.add(item.id);
      else bucket.delete(item.id);
    }

    options.applySelected({
      bookIds: Array.from(nextBooks),
      collectionIds: Array.from(nextCollections)
    });
  }

  function updateAtPoint(x: number, y: number) {
    if (!session || !session.active) return;
    const hit = readItemFromElement(document.elementFromPoint(x, y));
    if (!hit) return;
    const items = options.getItems();
    const index = items.findIndex(item => item.kind === hit.kind && item.id === hit.id);
    if (index < 0 || index === session.lastIndex) return;
    session.lastIndex = index;
    applyRange(index);
  }

  function updateAutoScroll() {
    if (!session || !session.active || !session.scrollEl) {
      stopAutoScroll();
      return;
    }
    const scroller = session.scrollEl;
    const rect = scroller === document.scrollingElement
      ? { top: 0, bottom: document.documentElement.clientHeight }
      : scroller.getBoundingClientRect();
    const height = rect.bottom - rect.top;
    if (!height) {
      stopAutoScroll();
      return;
    }
    const edge = Math.min(AUTO_SCROLL_EDGE, height * 0.22);
    let velocity = 0;
    if (session.lastY < rect.top + edge) {
      velocity = -Math.ceil(AUTO_SCROLL_MAX_SPEED * Math.min(1, (rect.top + edge - session.lastY) / edge));
    } else if (session.lastY > rect.bottom - edge) {
      velocity = Math.ceil(AUTO_SCROLL_MAX_SPEED * Math.min(1, (session.lastY - (rect.bottom - edge)) / edge));
    }
    autoScrollVelocity = velocity;
    if (velocity && !autoScrollFrame) {
      autoScrollFrame = window.requestAnimationFrame(tickAutoScroll);
    } else if (!velocity) {
      stopAutoScroll();
    }
  }

  function tickAutoScroll() {
    autoScrollFrame = 0;
    if (!session || !session.active || !session.scrollEl || !autoScrollVelocity) return;
    const scroller = session.scrollEl;
    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const nextTop = Math.max(0, Math.min(maxTop, scroller.scrollTop + autoScrollVelocity));
    if (nextTop === scroller.scrollTop) {
      autoScrollVelocity = 0;
      return;
    }
    scroller.scrollTop = nextTop;
    updateAtPoint(session.lastX, session.lastY);
    autoScrollFrame = window.requestAnimationFrame(tickAutoScroll);
  }

  function activateSession(x: number, y: number) {
    if (!session || session.active) return;
    session.active = true;
    swipeSelecting.value = true;
    document.body.classList.add('md-swipe-selecting');
    if (session.pointerType === 'touch') {
      try { navigator.vibrate?.(10); } catch {}
    }
    // 立刻将起点本身纳入选区，并同步当前落点区间
    const items = options.getItems();
    const anchorIndex = items.findIndex(item => itemKey(item.kind, item.id) === session!.anchorKey);
    if (anchorIndex >= 0) {
      session.lastIndex = anchorIndex;
      applyRange(anchorIndex);
    }
    updateAtPoint(x, y);
    updateAutoScroll();
  }

  function finishSession() {
    const wasActive = !!session?.active;
    detachWindowListeners();
    stopAutoScroll();
    session = null;
    swipeSelecting.value = false;
    document.body.classList.remove('md-swipe-selecting');
    if (wasActive) armClickGuard();
  }

  function onWindowTouchMove(event: TouchEvent) {
    if (!session || session.pointerType !== 'touch') return;
    if (event.touches.length !== 1) {
      finishSession();
      return;
    }
    const touch = event.touches[0];
    if (!touch) return;
    session.lastX = touch.clientX;
    session.lastY = touch.clientY;

    if (!session.active) {
      const dx = Math.abs(touch.clientX - session.startX);
      const dy = Math.abs(touch.clientY - session.startY);
      if (Math.hypot(dx, dy) < TOUCH_ACTIVATE_DISTANCE) return;
      if (dx > dy * TOUCH_HORIZONTAL_RATIO && event.cancelable) {
        event.preventDefault();
        activateSession(touch.clientX, touch.clientY);
      } else {
        // 纵向滑动：交还给原生页面滚动
        finishSession();
      }
      return;
    }

    if (event.cancelable) event.preventDefault();
    updateAtPoint(touch.clientX, touch.clientY);
    updateAutoScroll();
  }

  function onWindowPointerMove(event: PointerEvent) {
    if (!session || event.pointerId !== session.pointerId) return;
    if (session.pointerType === 'touch') return; // 触控交由 non-passive touchmove 处理，确保能及时阻止滚动
    if ((event.buttons & 1) === 0) {
      finishSession();
      return;
    }

    session.lastX = event.clientX;
    session.lastY = event.clientY;

    if (!session.active) {
      const distance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
      const hit = readItemFromElement(document.elementFromPoint(event.clientX, event.clientY));
      const crossedAnother = !!hit && itemKey(hit.kind, hit.id) !== session.anchorKey;
      if (distance < MOUSE_ACTIVATE_DISTANCE && !crossedAnother) return;
      activateSession(event.clientX, event.clientY);
      return;
    }

    updateAtPoint(event.clientX, event.clientY);
    updateAutoScroll();
  }

  function onWindowPointerEnd(event: PointerEvent) {
    if (!session || event.pointerId !== session.pointerId) return;
    finishSession();
  }

  function onPointerDown(event: PointerEvent) {
    if (!options.enabled()) return;
    if (!event.isPrimary) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    const hit = readItemFromElement(event.target);
    if (!hit) return;

    const items = options.getItems();
    const anchorKey = itemKey(hit.kind, hit.id);
    const anchorIndex = items.findIndex(item => itemKey(item.kind, item.id) === anchorKey);
    if (anchorIndex < 0) return;

    const snapshot = options.getSelected();
    const baseBookIds = new Set(snapshot.bookIds);
    const baseCollectionIds = new Set(snapshot.collectionIds);
    const wasSelected = hit.kind === 'book' ? baseBookIds.has(hit.id) : baseCollectionIds.has(hit.id);

    finishSession();
    session = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      active: false,
      anchorKey,
      lastIndex: anchorIndex,
      targetSelected: !wasSelected,
      baseBookIds,
      baseCollectionIds,
      scrollEl: options.getScrollContainer?.() ?? findScrollParent(event.target instanceof Element ? event.target : null)
    };

    window.addEventListener('pointermove', onWindowPointerMove);
    window.addEventListener('pointerup', onWindowPointerEnd);
    window.addEventListener('pointercancel', onWindowPointerEnd);
    if (event.pointerType === 'touch') {
      window.addEventListener('touchmove', onWindowTouchMove, { passive: false });
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', clearClickGuard, true);
    document.addEventListener('click', onDocumentClick, true);
  }

  onBeforeUnmount(() => {
    finishSession();
    clearClickGuard();
    if (typeof document !== 'undefined') {
      document.removeEventListener('pointerdown', clearClickGuard, true);
      document.removeEventListener('click', onDocumentClick, true);
    }
  });

  return {
    swipeSelecting,
    onPointerDown,
    cancelSwipeSelect: finishSession
  };
}
