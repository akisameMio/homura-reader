/* ============================================================================
   HOMURA · Sheet 拖动交互（手机底部双档位 + 桌面侧边栏右滑收回）
   ----------------------------------------------------------------------------
   - 手机（isCompact）：顶部拖拽条和整个 Sheet 都能起手，向上拖升到状态栏下方
     的大档位，向下拖先收缩回默认档位，继续下拉才关闭。
   - 桌面侧边栏（!isCompact）：从面板内任意非输入/滑条区域按住向右拖动，卡片与
     遮罩同步跟手右移；松手后按距离与速度用物理弹簧回弹或滑出关闭。
   位移、高度与遮罩进度直接写 DOM，避免手势期间触发响应式重渲染。
   ========================================================================== */

import { onBeforeUnmount, shallowRef, watch } from 'vue';
import { makeAxis, prefersReducedMotion, runSpring } from '../services/spring.ts';

const SETTLE_MS = 200;
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const SIDE_SPRING = { stiffness: 760, damping: 1, posEpsilon: 0.4, velEpsilon: 14 };
const DRAG_INTENT_PX = 8;
const FLICK_VELOCITY = 0.6;
const SIDE_FLICK_CLOSE_VELOCITY = 0.5;
const SIDE_FLICK_CANCEL_VELOCITY = -0.35;
const EXPAND_VELOCITY = 0.35;
// 手机底部 Sheet：这些交互元素自己消费手势，不接管为整卡拖动
const NO_DRAG_SELECTOR = [
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'label',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="slider"]',
  '[role="switch"]',
  '[role="tab"]',
  '[data-sheet-no-drag]'
].join(', ');
// 桌面侧边栏：保留输入框文本选择、滑条拖动与显式禁拖区；按钮/列表项超过横向阈值后接管并吞掉 click
const SIDE_NO_DRAG_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[role="slider"]',
  '[data-sheet-no-drag]'
].join(', ');

interface DragState {
  axis: 'x' | 'y';
  source: 'handle' | 'sheet';
  pointerId: number | null;
  touchId: number | null;
  captureTarget: HTMLElement | null;
  startX: number;
  startY: number;
  startedAt: number;
  startHeight: number;
  currentHeight: number;
  baseHeight: number;
  maxHeight: number;
  width: number;
  offset: number;
  lastPos: number;
  lastTime: number;
  velocity: number;
  userSelect: string;
}

interface PendingGesture {
  axis: 'x' | 'y';
  pointerId: number | null;
  touchId: number | null;
  startX: number;
  startY: number;
  startedAt: number;
  scrollParent: HTMLElement | null;
}

export function useSheetDrag({ isCompact, canDrag = isCompact, isOpen, side, onClose, onDragBegin, onDragProgress }: {
  isCompact: { value: boolean };
  canDrag?: { value: boolean };
  isOpen: { value: boolean };
  side?: { value: 'left' | 'right' };
  onClose: () => void;
  onDragBegin?: () => void;
  onDragProgress?: (progress: number | null) => void;
}) {
  function horizontalSign() {
    return side?.value === 'left' ? -1 : 1;
  }
  const sheetRef = shallowRef<HTMLElement | null>(null);
  let drag: DragState | null = null;
  let dragFrame: number | null = null;
  let dragClientX = 0;
  let dragClientY = 0;
  let pendingTouch: PendingGesture | null = null;
  let pendingMouse: PendingGesture | null = null;
  let motionTimer: ReturnType<typeof setTimeout> | null = null;
  let detachSettle: (() => void) | null = null;
  let cancelSideSpring: (() => void) | null = null;
  let closeAfterDrag = false;
  let suppressClick = false;
  let suppressTimer: ReturnType<typeof setTimeout> | null = null;
  let detachSheet: (() => void) | null = null;
  let baseHeight = 0;

  function clearMotionTimer() {
    if (motionTimer) {
      clearTimeout(motionTimer);
      motionTimer = null;
    }
    detachSettle?.();
    detachSettle = null;
    cancelSideSpring?.();
    cancelSideSpring = null;
  }

  function releaseCapture(activeDrag: DragState) {
    if (!activeDrag.captureTarget || activeDrag.pointerId == null) return;
    try {
      activeDrag.captureTarget.releasePointerCapture?.(activeDrag.pointerId);
    } catch (e) {}
  }

  function resetMotion(keepHeight = false) {
    clearMotionTimer();
    cancelDragFrame();
    const activeDrag = drag;
    drag = null;
    if (activeDrag) releaseCapture(activeDrag);
    pendingTouch = null;
    pendingMouse = null;
    onDragProgress?.(null);
    const el = sheetRef.value;
    if (!el) return;
    if (el.style.transition) el.style.transition = '';
    if (el.style.transform) el.style.transform = '';
    if (el.style.willChange) el.style.willChange = '';
    if (el.style.userSelect) el.style.userSelect = '';
    if (!keepHeight) {
      if (el.style.height) el.style.height = '';
      el.classList.remove('is-sheet-expanded');
    }
  }

  function findScrollParent(target: Element | null, boundary: HTMLElement) {
    let node: HTMLElement | null = target instanceof HTMLElement ? target : target?.parentElement ?? null;
    while (node && node !== boundary) {
      const overflowY = getComputedStyle(node).overflowY;
      if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) return node;
      node = node.parentElement;
    }
    return null;
  }

  function findHorizontalScrollParent(target: Element | null, boundary: HTMLElement) {
    let node: HTMLElement | null = target instanceof HTMLElement ? target : target?.parentElement ?? null;
    while (node && node !== boundary) {
      const overflowX = getComputedStyle(node).overflowX;
      if ((overflowX === 'auto' || overflowX === 'scroll') && node.scrollWidth > node.clientWidth + 1) return node;
      node = node.parentElement;
    }
    return null;
  }

  function beginDrag(options: {
    axis: 'x' | 'y';
    source: DragState['source'];
    startX: number;
    startY: number;
    startedAt: number;
    offset: number;
    pointerId?: number | null;
    touchId?: number | null;
    captureTarget?: HTMLElement | null;
  }) {
    const el = sheetRef.value;
    if (!el) return;
    onDragBegin?.();
    clearMotionTimer();
    const startHeight = el.offsetHeight || baseHeight || 480;
    const width = el.offsetWidth || 372;
    // 默认档没有内联高度；布局或视口变化后按当前实际高度刷新基层，避免回弹到旧尺寸。
    if (options.axis === 'y' && !el.style.height) baseHeight = startHeight;
    const maxHeight = options.axis === 'y' ? readMaxHeight(el, startHeight) : startHeight;
    if (options.axis === 'y' && maxHeight > (baseHeight || startHeight) + 1) {
      el.classList.add('is-sheet-expanded');
    }
    const sign = horizontalSign();
    const initialPos = options.axis === 'x' ? (options.startX + options.offset * sign) * sign : options.startY + options.offset;
    drag = {
      axis: options.axis,
      source: options.source,
      pointerId: options.pointerId ?? null,
      touchId: options.touchId ?? null,
      captureTarget: options.captureTarget ?? null,
      startX: options.startX,
      startY: options.startY,
      startedAt: options.startedAt,
      startHeight,
      currentHeight: startHeight,
      baseHeight: baseHeight || startHeight,
      maxHeight,
      width,
      offset: 0,
      lastPos: initialPos,
      lastTime: performance.now(),
      velocity: 0,
      userSelect: el.style.userSelect
    };
    el.style.transition = 'none';
    if (options.axis === 'y') {
      // 打断上一轮高度过渡时立即冻结当前实测高度，避免快速连拖出现单帧高度跳变。
      if (el.style.height) el.style.height = `${Math.round(startHeight)}px`;
    } else {
      el.style.transform = 'translate3d(0, 0, 0)';
      el.style.willChange = 'transform';
    }
    if (options.source === 'sheet') el.style.userSelect = 'none';
    if (options.axis === 'x') {
      try {
        const selection = window.getSelection?.();
        if (selection && !selection.isCollapsed) selection.removeAllRanges();
      } catch (e) {}
    }
    queueDrag(
      options.axis === 'x' ? options.startX + options.offset * sign : options.startX,
      options.axis === 'y' ? options.startY + options.offset : options.startY
    );
  }

  function hasScrollableOverflow(el: HTMLElement) {
    const body = el.querySelector<HTMLElement>('.md-mobile-sheet-body');
    if (body && body.scrollHeight > body.clientHeight + 1) return true;
    for (const node of el.querySelectorAll<HTMLElement>('*')) {
      const overflowY = getComputedStyle(node).overflowY;
      if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
        return true;
      }
    }
    return false;
  }

  function readMaxHeight(el: HTMLElement, fallback: number) {
    const expanded = el.classList.contains('is-sheet-expanded');
    if (!expanded && !hasScrollableOverflow(el)) return fallback;
    if (!expanded) el.classList.add('is-sheet-expanded');
    const value = parseFloat(getComputedStyle(el).maxHeight);
    if (!expanded) el.classList.remove('is-sheet-expanded');
    if (Number.isFinite(value) && value > 0) return value;
    return window.innerHeight || fallback;
  }

  function applyHeight(el: HTMLElement, height: number) {
    if (!drag) return;
    const next = Math.min(drag.maxHeight, Math.max(drag.baseHeight, height));
    el.style.height = `${Math.round(next)}px`;
  }

  function cancelDragFrame() {
    if (dragFrame === null) return;
    cancelAnimationFrame(dragFrame);
    dragFrame = null;
  }

  function recordVelocity(activeDrag: DragState, pos: number) {
    const now = performance.now();
    const dt = now - activeDrag.lastTime;
    if (dt >= 4) {
      const instant = (pos - activeDrag.lastPos) / dt;
      activeDrag.velocity = activeDrag.velocity * 0.4 + instant * 0.6;
      activeDrag.lastPos = pos;
      activeDrag.lastTime = now;
    }
  }

  function queueDrag(clientX: number, clientY: number) {
    dragClientX = clientX;
    dragClientY = clientY;
    if (drag) recordVelocity(drag, drag.axis === 'x' ? clientX * horizontalSign() : clientY);
    if (dragFrame !== null) return;
    dragFrame = requestAnimationFrame(() => {
      dragFrame = null;
      updateDrag(dragClientX, dragClientY);
    });
  }

  function updateDrag(clientX: number, clientY: number) {
    const el = sheetRef.value;
    if (!drag || !el) return;
    if (drag.axis === 'x') {
      const sign = horizontalSign();
      const dist = Math.max(0, (clientX - drag.startX) * sign);
      drag.offset = dist;
      el.style.transform = `translate3d(${dist * sign}px, 0, 0)`;
      onDragProgress?.(Math.min(1, dist / Math.max(1, drag.width)));
      return;
    }
    const dy = clientY - drag.startY;
    if (dy < 0) {
      drag.currentHeight = Math.min(drag.maxHeight, drag.startHeight - dy);
      applyHeight(el, drag.currentHeight);
      drag.offset = 0;
      if (el.style.transform) el.style.transform = '';
      return;
    }
    const shrinkable = Math.max(0, drag.startHeight - drag.baseHeight);
    const shrink = Math.min(dy, shrinkable);
    drag.currentHeight = drag.startHeight - shrink;
    if (shrink > 0) applyHeight(el, drag.currentHeight);
    drag.offset = Math.max(0, dy - shrink);
    el.style.transform = drag.offset > 0 ? `translate3d(0, ${drag.offset}px, 0)` : '';
  }

  function animateSideSettle(el: HTMLElement, fromOffset: number, width: number, velocityPxPerMs: number, shouldClose: boolean) {
    const sign = horizontalSign();
    const finish = () => {
      cancelSideSpring = null;
      el.style.userSelect = '';
      if (shouldClose) {
        closeAfterDrag = true;
        el.style.transition = 'none';
        el.style.transform = `translate3d(${sign * 100}%, 0, 0)`;
        onDragProgress?.(1);
        onClose();
        return;
      }
      el.style.transition = '';
      el.style.transform = '';
      el.style.willChange = '';
      onDragProgress?.(null);
    };

    if (prefersReducedMotion() || !width) {
      finish();
      return;
    }

    const target = shouldClose ? width : 0;
    const axis = makeAxis(fromOffset, SIDE_SPRING.stiffness);
    axis.target = target;
    axis.vel = Math.max(-2400, Math.min(2400, velocityPxPerMs * 1000));
    const apply = () => {
      const pos = Math.max(0, axis.pos);
      el.style.transform = `translate3d(${(pos * sign).toFixed(2)}px, 0, 0)`;
      onDragProgress?.(Math.min(1, pos / Math.max(1, width)));
    };
    el.style.transition = 'none';
    el.style.willChange = 'transform';
    apply();
    cancelSideSpring = runSpring(
      [axis],
      apply,
      finish,
      shouldClose ? { ...SIDE_SPRING, stopWhen: () => axis.pos >= width - 6 } : SIDE_SPRING
    );
  }

  function settleBack() {
    cancelDragFrame();
    const activeDrag = drag;
    drag = null;
    if (activeDrag) releaseCapture(activeDrag);
    pendingTouch = null;
    pendingMouse = null;
    const el = sheetRef.value;
    if (!el) return;
    clearMotionTimer();
    if (activeDrag?.axis === 'x') {
      animateSideSettle(el, activeDrag.offset, activeDrag.width, 0, false);
      return;
    }
    const settleMs = prefersReducedMotion() ? 0 : SETTLE_MS;
    const targetHeight = activeDrag?.startHeight ?? el.offsetHeight;
    const heightChanged = activeDrag ? Math.abs(activeDrag.currentHeight - targetHeight) > 0.5 : false;
    const transformChanged = (activeDrag?.offset ?? 0) > 0.5 || !!el.style.transform;
    const finish = () => {
      motionTimer = null;
      if (el.style.transition) el.style.transition = '';
      if (el.style.transform) el.style.transform = '';
      if (el.style.willChange) el.style.willChange = '';
      if (el.style.userSelect) el.style.userSelect = '';
      if (targetHeight <= (activeDrag?.baseHeight ?? 0) + 1) {
        el.style.height = '';
        el.classList.remove('is-sheet-expanded');
      }
    };
    if (settleMs === 0 || (!heightChanged && !transformChanged)) {
      finish();
      return;
    }
    const transitions: string[] = [];
    if (heightChanged) transitions.push(`height ${settleMs}ms ${EASE}`);
    if (transformChanged) transitions.push(`transform ${settleMs}ms ${EASE}`);
    el.style.transition = transitions.join(', ');
    if (heightChanged) el.style.height = `${Math.round(targetHeight)}px`;
    if (transformChanged) el.style.transform = 'translate3d(0, 0, 0)';
    motionTimer = setTimeout(finish, settleMs + 40);
  }

  function finishDrag() {
    const activeDrag = drag;
    if (!activeDrag) return;
    if (dragFrame !== null) {
      cancelDragFrame();
      updateDrag(dragClientX, dragClientY);
    }
    const el = sheetRef.value;

    if (activeDrag.axis === 'x') {
      const idleMs = performance.now() - activeDrag.lastTime;
      const velocity = idleMs > 90 ? 0 : activeDrag.velocity;
      const closeThreshold = Math.min(120, activeDrag.width * 0.3);
      const shouldClose = velocity >= SIDE_FLICK_CANCEL_VELOCITY
        && (activeDrag.offset > closeThreshold || (activeDrag.offset > 24 && velocity > SIDE_FLICK_CLOSE_VELOCITY));

      drag = null;
      releaseCapture(activeDrag);

      if (!el) {
        if (shouldClose) onClose();
        return;
      }

      clearMotionTimer();
      animateSideSettle(el, activeDrag.offset, activeDrag.width, velocity, shouldClose);
      return;
    }

    const elapsed = Math.max(performance.now() - activeDrag.startedAt, 1);
    const velocity = activeDrag.offset / elapsed;
    const heightVelocity = (activeDrag.currentHeight - activeDrag.startHeight) / elapsed;
    const range = Math.max(1, activeDrag.maxHeight - activeDrag.baseHeight);
    const expansion = (activeDrag.currentHeight - activeDrag.baseHeight) / range;
    const expandable = activeDrag.maxHeight > activeDrag.baseHeight + 1;
    const closeThreshold = Math.min(112, (activeDrag.baseHeight || 480) * 0.22);
    const shouldClose = activeDrag.offset > closeThreshold || (activeDrag.offset > 24 && velocity > FLICK_VELOCITY);
    const snapToExpanded = !shouldClose
      && expandable
      && activeDrag.offset <= 0
      && (expansion > 0.5 || heightVelocity > EXPAND_VELOCITY);
    const targetHeight = snapToExpanded ? activeDrag.maxHeight : activeDrag.baseHeight;
    const heightChanged = Math.abs(activeDrag.currentHeight - targetHeight) > 0.5;
    const settleMs = prefersReducedMotion() ? 0 : SETTLE_MS;

    drag = null;
    releaseCapture(activeDrag);

    if (!el) {
      if (shouldClose) onClose();
      return;
    }

    const transformChanged = shouldClose || activeDrag.offset > 0.5 || !!el.style.transform;
    clearMotionTimer();

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearMotionTimer();
      el.style.userSelect = '';
      if (shouldClose) {
        // Sheet 已经移出屏幕，关闭时禁用二次离场动画，避免先弹回顶部再下滑
        closeAfterDrag = true;
        el.style.transition = 'none';
        el.style.transform = 'translate3d(0, 100%, 0)';
        onClose();
        return;
      }
      el.style.transition = '';
      if (el.style.transform) el.style.transform = '';
      if (el.style.willChange) el.style.willChange = '';
      // 扩展档位保留内联高度与上限类名，默认档位交还给 CSS 按内容自适应
      el.classList.toggle('is-sheet-expanded', snapToExpanded);
      el.style.height = snapToExpanded ? `${Math.round(activeDrag.maxHeight)}px` : '';
    };
    const onTransitionEnd = (transitionEvent: TransitionEvent) => {
      if (transitionEvent.target !== el) return;
      if (transitionEvent.propertyName === 'transform' || transitionEvent.propertyName === 'height') finish();
    };

    if (settleMs === 0 || (!heightChanged && !transformChanged)) {
      finish();
      return;
    }
    const transitions: string[] = [];
    if (heightChanged) transitions.push(`height ${settleMs}ms ${EASE}`);
    if (transformChanged) transitions.push(`transform ${settleMs}ms ${EASE}`);
    el.style.transition = transitions.join(', ');
    el.addEventListener('transitionend', onTransitionEnd);
    const frame = requestAnimationFrame(() => {
      if (heightChanged) el.style.height = `${Math.round(targetHeight)}px`;
      if (transformChanged) el.style.transform = shouldClose ? 'translate3d(0, 100%, 0)' : 'translate3d(0, 0, 0)';
    });
    detachSettle = () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('transitionend', onTransitionEnd);
    };
    motionTimer = setTimeout(finish, settleMs + 40);
  }

  // 顶部拖拽条：走 pointer 事件，鼠标与触摸都能用（仅手机底部 Sheet）
  function onDragStart(event: PointerEvent) {
    if (!isCompact.value || !canDrag.value || !isOpen.value || (event.pointerType === 'mouse' && event.button !== 0)) return;
    if (drag) return;
    const el = sheetRef.value;
    if (!el) return;

    const captureTarget = event.currentTarget as HTMLElement;
    beginDrag({
      axis: 'y',
      source: 'handle',
      startX: event.clientX,
      startY: event.clientY,
      startedAt: performance.now(),
      offset: 0,
      pointerId: event.pointerId,
      captureTarget
    });
    try {
      captureTarget.setPointerCapture?.(event.pointerId);
    } catch (e) {}
    event.preventDefault();
  }

  function onDragMove(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    queueDrag(event.clientX, event.clientY);
    event.preventDefault();
  }

  function onDragEnd(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    finishDrag();
  }

  function onDragCancel(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    settleBack();
  }

  // 整张 Sheet：触摸手势用 touch 事件，才能在手势开始时拦住原生滚动
  function onSheetTouchStart(event: TouchEvent) {
    if (!canDrag.value || !isOpen.value || drag) return;
    if (event.touches.length !== 1) {
      pendingTouch = null;
      return;
    }
    const el = sheetRef.value;
    const target = event.target instanceof Element ? event.target : null;
    if (!el || !target) return;
    const compact = isCompact.value;
    const noDrag = compact ? NO_DRAG_SELECTOR : SIDE_NO_DRAG_SELECTOR;
    if (target.closest('[data-sheet-drag-handle]') || target.closest(noDrag)) {
      pendingTouch = null;
      return;
    }
    const touch = event.touches[0];
    pendingTouch = {
      axis: compact ? 'y' : 'x',
      pointerId: null,
      touchId: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      startedAt: performance.now(),
      scrollParent: compact ? findScrollParent(target, el) : findHorizontalScrollParent(target, el)
    };
  }

  function onSheetTouchMove(event: TouchEvent) {
    if (drag?.source === 'sheet') {
      const touchId = drag.touchId;
      const touch = Array.from(event.touches).find(item => item.identifier === touchId);
      if (!touch) return;
      if (event.cancelable) event.preventDefault();
      queueDrag(touch.clientX, touch.clientY);
      return;
    }
    const pending = pendingTouch;
    if (!pending) return;
    const touch = Array.from(event.touches).find(item => item.identifier === pending.touchId);
    if (!touch) return;
    const dx = touch.clientX - pending.startX;
    const dy = touch.clientY - pending.startY;
    if (Math.abs(dx) < DRAG_INTENT_PX && Math.abs(dy) < DRAG_INTENT_PX) return;

    if (pending.axis === 'x') {
      const sign = horizontalSign();
      const signedDx = dx * sign;
      if (signedDx <= 0 || Math.abs(dy) >= Math.abs(dx)) {
        pendingTouch = null;
        return;
      }
      if (pending.scrollParent) {
        const atEdge = sign === 1
          ? pending.scrollParent.scrollLeft <= 0
          : pending.scrollParent.scrollLeft + pending.scrollParent.clientWidth >= pending.scrollParent.scrollWidth - 1;
        if (!atEdge) {
          pendingTouch = null;
          return;
        }
      }
      if (!event.cancelable) {
        pendingTouch = null;
        return;
      }
      event.preventDefault();
      pendingTouch = null;
      beginDrag({
        axis: 'x',
        source: 'sheet',
        startX: pending.startX,
        startY: pending.startY,
        startedAt: pending.startedAt,
        offset: signedDx,
        touchId: touch.identifier
      });
      return;
    }

    // 横向手势交还给内容；滚动条不在顶部时上下拖动都交还给原生滚动
    if (Math.abs(dx) > Math.abs(dy)) {
      pendingTouch = null;
      return;
    }
    if (pending.scrollParent && pending.scrollParent.scrollTop > 0) {
      pendingTouch = null;
      return;
    }
    // 已经到最大档位时，向上拖动应该继续滚动内容
    const sheet = sheetRef.value;
    if (dy < 0 && sheet && sheet.offsetHeight >= readMaxHeight(sheet, sheet.offsetHeight) - 1) {
      pendingTouch = null;
      return;
    }
    if (!event.cancelable) {
      pendingTouch = null;
      return;
    }
    event.preventDefault();
    pendingTouch = null;
    beginDrag({
      axis: 'y',
      source: 'sheet',
      startX: pending.startX,
      startY: pending.startY,
      startedAt: pending.startedAt,
      offset: dy,
      touchId: touch.identifier
    });
  }

  function onSheetTouchEnd(event: TouchEvent) {
    pendingTouch = null;
    if (!drag || drag.source !== 'sheet') return;
    const ended = Array.from(event.changedTouches || []);
    if (drag.touchId != null && ended.length && !ended.some(touch => touch.identifier === drag?.touchId)) return;
    if (event.type === 'touchcancel') settleBack();
    else finishDrag();
  }

  // 整张 Sheet：鼠标拖拽走 pointer 事件，移动超过阈值后才接管
  function onSheetPointerDown(event: PointerEvent) {
    suppressClick = false;
    if (event.pointerType === 'touch' || !canDrag.value || !isOpen.value || drag) return;
    if (event.button !== 0) return;
    const el = sheetRef.value;
    const target = event.target instanceof Element ? event.target : null;
    if (!el || !target) return;
    const compact = isCompact.value;
    const noDrag = compact ? NO_DRAG_SELECTOR : SIDE_NO_DRAG_SELECTOR;
    if (target.closest('[data-sheet-drag-handle]') || target.closest(noDrag)) {
      pendingMouse = null;
      return;
    }
    pendingMouse = {
      axis: compact ? 'y' : 'x',
      pointerId: event.pointerId,
      touchId: null,
      startX: event.clientX,
      startY: event.clientY,
      startedAt: performance.now(),
      scrollParent: compact ? findScrollParent(target, el) : findHorizontalScrollParent(target, el)
    };
  }

  function onSheetPointerMove(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    if (drag) {
      if (drag.source !== 'sheet' || drag.pointerId !== event.pointerId) return;
      event.preventDefault();
      queueDrag(event.clientX, event.clientY);
      return;
    }
    const pending = pendingMouse;
    if (!pending || pending.pointerId !== event.pointerId) return;
    const dx = event.clientX - pending.startX;
    const dy = event.clientY - pending.startY;
    if (Math.abs(dx) < DRAG_INTENT_PX && Math.abs(dy) < DRAG_INTENT_PX) return;

    if (pending.axis === 'x') {
      const sign = horizontalSign();
      const signedDx = dx * sign;
      if (signedDx <= 0 || Math.abs(dy) >= Math.abs(dx)) {
        pendingMouse = null;
        return;
      }
      if (pending.scrollParent) {
        const atEdge = sign === 1
          ? pending.scrollParent.scrollLeft <= 0
          : pending.scrollParent.scrollLeft + pending.scrollParent.clientWidth >= pending.scrollParent.scrollWidth - 1;
        if (!atEdge) {
          pendingMouse = null;
          return;
        }
      }
      pendingMouse = null;
      const el = sheetRef.value;
      if (!el) return;
      event.preventDefault();
      suppressClick = true;
      clearTimeout(suppressTimer ?? undefined);
      suppressTimer = setTimeout(() => {
        suppressClick = false;
      }, 350);
      beginDrag({
        axis: 'x',
        source: 'sheet',
        startX: pending.startX,
        startY: pending.startY,
        startedAt: pending.startedAt,
        offset: signedDx,
        pointerId: event.pointerId,
        captureTarget: el
      });
      try {
        el.setPointerCapture?.(event.pointerId);
      } catch (e) {}
      return;
    }

    if (Math.abs(dx) > Math.abs(dy)) {
      pendingMouse = null;
      return;
    }
    if (pending.scrollParent && pending.scrollParent.scrollTop > 0) {
      pendingMouse = null;
      return;
    }
    pendingMouse = null;
    const el = sheetRef.value;
    if (!el) return;
    // 已经到最大档位时，向上拖动应该继续滚动内容
    if (dy < 0 && el.offsetHeight >= readMaxHeight(el, el.offsetHeight) - 1) return;
    event.preventDefault();
    suppressClick = true;
    clearTimeout(suppressTimer ?? undefined);
    suppressTimer = setTimeout(() => {
      suppressClick = false;
    }, 350);
    beginDrag({
      axis: 'y',
      source: 'sheet',
      startX: pending.startX,
      startY: pending.startY,
      startedAt: pending.startedAt,
      offset: dy,
      pointerId: event.pointerId,
      captureTarget: el
    });
    try {
      el.setPointerCapture?.(event.pointerId);
    } catch (e) {}
  }

  function onSheetPointerUp(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    if (pendingMouse && pendingMouse.pointerId === event.pointerId) {
      pendingMouse = null;
      return;
    }
    if (!drag || drag.source !== 'sheet' || drag.pointerId !== event.pointerId) return;
    finishDrag();
  }

  function onSheetPointerCancel(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    pendingMouse = null;
    if (!drag || drag.source !== 'sheet' || drag.pointerId !== event.pointerId) return;
    settleBack();
  }

  function onSheetDragStart(event: DragEvent) {
    if (drag || pendingMouse) event.preventDefault();
  }

  function onClickCapture(event: MouseEvent) {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }

  function bindSheet(el: HTMLElement | null) {
    detachSheet?.();
    detachSheet = null;
    if (!el) {
      baseHeight = 0;
      return;
    }
    baseHeight = el.offsetHeight;
    el.addEventListener('touchstart', onSheetTouchStart, { passive: true });
    el.addEventListener('touchmove', onSheetTouchMove, { passive: false });
    el.addEventListener('touchend', onSheetTouchEnd);
    el.addEventListener('touchcancel', onSheetTouchEnd);
    el.addEventListener('pointerdown', onSheetPointerDown);
    el.addEventListener('pointermove', onSheetPointerMove);
    el.addEventListener('pointerup', onSheetPointerUp);
    el.addEventListener('pointercancel', onSheetPointerCancel);
    el.addEventListener('dragstart', onSheetDragStart);
    el.addEventListener('click', onClickCapture, true);
    detachSheet = () => {
      el.removeEventListener('touchstart', onSheetTouchStart);
      el.removeEventListener('touchmove', onSheetTouchMove);
      el.removeEventListener('touchend', onSheetTouchEnd);
      el.removeEventListener('touchcancel', onSheetTouchEnd);
      el.removeEventListener('pointerdown', onSheetPointerDown);
      el.removeEventListener('pointermove', onSheetPointerMove);
      el.removeEventListener('pointerup', onSheetPointerUp);
      el.removeEventListener('pointercancel', onSheetPointerCancel);
      el.removeEventListener('dragstart', onSheetDragStart);
      el.removeEventListener('click', onClickCapture, true);
    };
  }

  watch(sheetRef, element => bindSheet(element), { flush: 'post' });

  watch([isOpen, isCompact, canDrag], ([open, compact, enabled], previous) => {
    const compactChanged = !!previous && previous[1] !== compact;
    if (open) {
      closeAfterDrag = false;
      // 桌面侧栏的入场位移由 useSheetSpring 接管，打开阶段不能在这里清空 transform。
      if (compactChanged || (!enabled && (drag || motionTimer || cancelSideSpring || pendingTouch || pendingMouse))) resetMotion();
      return;
    }
    if (closeAfterDrag) closeAfterDrag = false;
    // 关闭时保留当前高度，让离场弹簧从展开后的尺寸滑出
    else resetMotion(!open && !compactChanged);
  });

  onBeforeUnmount(() => {
    detachSheet?.();
    detachSheet = null;
    clearTimeout(suppressTimer ?? undefined);
    resetMotion();
  });

  return {
    sheetRef,
    onDragStart,
    onDragMove,
    onDragEnd,
    onDragCancel,
    resetMotion
  };
}
