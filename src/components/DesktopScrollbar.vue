<template>
  <div
    v-if="enabled"
    ref="railRef"
    class="desktop-scrollbar"
    :style="railStyle"
    data-sheet-no-drag
    role="scrollbar"
    :aria-label="t('滚动条')"
    aria-valuenow="0"
    tabindex="-1"
    @keydown="onKeydown"
    @pointerenter="onPointerEnter"
    @pointerleave="onPointerLeave"
    @pointerdown="onTrackPointerDown"
    @wheel="onWheel"
  >
    <div
      ref="thumbRef"
      class="desktop-scrollbar-thumb"
      @pointerdown.stop="onThumbPointerDown"
    ></div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, useId, watch, type PropType } from 'vue';
import { useI18n } from '../composables/useI18n.ts';
import { useViewport } from '../composables/useViewport.ts';
import { isAndroid } from '../services/platform.ts';
import {
  computeScrollbarMetrics,
  DESKTOP_SCROLLBAR_HIDE_DELAY,
  scrollTopForThumbOffset,
  scrollTopForTrackClick,
  type ScrollbarMetrics
} from '../services/desktopScrollbar.ts';

const props = defineProps({
  target: { type: Object as PropType<HTMLElement | null>, default: null },
  insetTop: { type: Number, default: 8 },
  insetBottom: { type: Number, default: 8 },
  disabled: { type: Boolean, default: false }
});

const { isCompact } = useViewport();
const { t } = useI18n();
const targetId = `desktop-scroll-target-${useId()}`;
const enabled = computed(() => !isCompact.value && !isAndroid && !props.disabled && !!props.target);
const railStyle = computed(() => ({
  '--scrollbar-inset-top': `${props.insetTop}px`,
  '--scrollbar-inset-bottom': `${props.insetBottom}px`
}));

const railRef = shallowRef<HTMLElement | null>(null);
const thumbRef = shallowRef<HTMLElement | null>(null);

let currentTarget: HTMLElement | null = null;
let currentRail: HTMLElement | null = null;
let metrics: ScrollbarMetrics = {
  scrollable: false,
  maxScroll: 0,
  thumbSize: 0,
  thumbOffset: 0,
  maxThumbOffset: 0
};
let syncFrame = 0;
let revealOnSync = false;
let hideTimer: number | null = null;
let hovered = false;
let dragging = false;
let dragPointerId: number | null = null;
let dragStartY = 0;
let dragStartThumbOffset = 0;
let resizeObserver: ResizeObserver | null = null;
let mutationObserver: MutationObserver | null = null;

function clearHideTimer() {
  if (hideTimer !== null) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function scheduleHide() {
  clearHideTimer();
  if (!currentRail || hovered || dragging || !metrics.scrollable) return;
  hideTimer = window.setTimeout(() => {
    hideTimer = null;
    if (!hovered && !dragging) {
      currentRail?.classList.remove('is-visible');
    }
  }, DESKTOP_SCROLLBAR_HIDE_DELAY);
}

function showTemporarily() {
  if (!currentRail || !metrics.scrollable) return;
  currentRail.classList.add('is-visible');
  if (hovered || dragging) {
    clearHideTimer();
    return;
  }
  scheduleHide();
}

function isPointInsideRail(clientX: number, clientY: number) {
  if (!currentRail) return false;
  const rect = currentRail.getBoundingClientRect();
  return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
}

function removeDragListeners(rail: HTMLElement | null) {
  rail?.removeEventListener('lostpointercapture', onDragLostCapture);
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', onDragEnd);
  window.removeEventListener('pointercancel', onDragEnd);
  window.removeEventListener('blur', onWindowBlur);
}

function endDrag(pointerEvent?: PointerEvent) {
  const rail = currentRail;
  const pointerId = dragPointerId;
  if (!dragging && pointerId === null) return;
  dragging = false;
  dragPointerId = null;
  removeDragListeners(rail);
  if (rail) {
    if (pointerId !== null) {
      try {
        if (rail.hasPointerCapture?.(pointerId)) rail.releasePointerCapture(pointerId);
      } catch {
        // 节点卸载或指针已释放时忽略
      }
    }
    rail.classList.remove('is-dragging');
  }
  if (pointerEvent) {
    hovered = isPointInsideRail(pointerEvent.clientX, pointerEvent.clientY);
    rail?.classList.toggle('is-hovered', hovered && metrics.scrollable);
  }
  if (!hovered && metrics.scrollable) scheduleHide();
}

function syncMetrics() {
  const target = currentTarget;
  const rail = currentRail;
  const thumb = thumbRef.value;
  if (!target || !rail || !thumb) return;

  metrics = computeScrollbarMetrics({
    scrollHeight: target.scrollHeight,
    clientHeight: target.clientHeight,
    scrollTop: target.scrollTop,
    trackLength: rail.clientHeight
  });

  rail.classList.toggle('is-scrollable', metrics.scrollable);
  rail.tabIndex = metrics.scrollable ? 0 : -1;
  rail.setAttribute('aria-valuenow', metrics.scrollable
    ? String(Math.round(Math.max(0, Math.min(1, target.scrollTop / metrics.maxScroll)) * 100))
    : '0');
  if (!metrics.scrollable) {
    clearHideTimer();
    hovered = false;
    rail.classList.remove('is-visible', 'is-hovered');
    endDrag();
    thumb.style.height = '';
    thumb.style.transform = '';
    return;
  }

  thumb.style.height = `${metrics.thumbSize.toFixed(2)}px`;
  thumb.style.transform = `translate3d(0, ${metrics.thumbOffset.toFixed(2)}px, 0)`;
}

function requestSync(reveal = false) {
  if (reveal) revealOnSync = true;
  if (syncFrame) return;
  syncFrame = window.requestAnimationFrame(() => {
    syncFrame = 0;
    const shouldReveal = revealOnSync;
    revealOnSync = false;
    syncMetrics();
    if (shouldReveal && metrics.scrollable) showTemporarily();
  });
}

function onTargetScroll() {
  requestSync(!currentTarget?.hasAttribute('data-desktop-scrollbar-silent'));
}

function onWindowResize() {
  requestSync(false);
}

function onPointerEnter() {
  syncMetrics();
  if (!metrics.scrollable || !currentRail) return;
  hovered = true;
  clearHideTimer();
  currentRail.classList.add('is-hovered', 'is-visible');
}

function onPointerLeave() {
  hovered = false;
  currentRail?.classList.remove('is-hovered');
  if (!dragging && metrics.scrollable) scheduleHide();
}

function onDragMove(event: PointerEvent) {
  if (!dragging || event.pointerId !== dragPointerId || !currentTarget) return;
  const deltaY = event.clientY - dragStartY;
  currentTarget.scrollTop = scrollTopForThumbOffset(dragStartThumbOffset + deltaY, metrics);
  syncMetrics();
}

function onDragEnd(event: PointerEvent) {
  if (!dragging || event.pointerId !== dragPointerId) return;
  endDrag(event);
}

function onDragLostCapture(event: PointerEvent) {
  if (!dragging || event.pointerId !== dragPointerId) return;
  endDrag();
}

function onWindowBlur() {
  if (!dragging) return;
  hovered = false;
  currentRail?.classList.remove('is-hovered');
  endDrag();
}

function beginDrag(pointerId: number, startClientY: number, startThumbOffset: number) {
  const rail = currentRail;
  if (!rail || !metrics.scrollable) return;
  endDrag();
  dragging = true;
  dragPointerId = pointerId;
  dragStartY = startClientY;
  dragStartThumbOffset = startThumbOffset;
  clearHideTimer();
  rail.classList.add('is-dragging', 'is-visible');
  try {
    rail.setPointerCapture(pointerId);
  } catch {
    // 非活跃指针时降级继续监听
  }
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragEnd);
  window.addEventListener('pointercancel', onDragEnd);
  rail.addEventListener('lostpointercapture', onDragLostCapture);
  window.addEventListener('blur', onWindowBlur);
}

function onThumbPointerDown(event: PointerEvent) {
  if (event.button !== 0) return;
  event.preventDefault();
  syncMetrics();
  if (!metrics.scrollable) return;
  beginDrag(event.pointerId, event.clientY, metrics.thumbOffset);
}

function onTrackPointerDown(event: PointerEvent) {
  if (event.button !== 0 || !currentRail || !currentTarget) return;
  event.preventDefault();
  syncMetrics();
  if (!metrics.scrollable) return;
  const localY = event.clientY - currentRail.getBoundingClientRect().top;
  currentTarget.scrollTop = scrollTopForTrackClick(localY, metrics);
  syncMetrics();
  beginDrag(event.pointerId, event.clientY, metrics.thumbOffset);
}

function onWheel(event: WheelEvent) {
  if (!currentTarget || !metrics.scrollable || event.ctrlKey) return;
  if (!event.deltaY || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? currentTarget.clientHeight : 1;
  event.preventDefault();
  event.stopPropagation();
  currentTarget.scrollTop += event.deltaY * unit;
}

function onKeydown(event: KeyboardEvent) {
  if (!currentTarget || !metrics.scrollable || event.altKey || event.ctrlKey || event.metaKey) return;
  let top = currentTarget.scrollTop;
  switch (event.key) {
    case 'ArrowUp': top -= 40; break;
    case 'ArrowDown': top += 40; break;
    case 'PageUp': top -= currentTarget.clientHeight; break;
    case 'PageDown': top += currentTarget.clientHeight; break;
    case 'Home': top = 0; break;
    case 'End': top = metrics.maxScroll; break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
  currentTarget.scrollTop = top;
  requestSync();
}

function observeChildren() {
  if (!resizeObserver || !currentTarget || !currentRail) return;
  resizeObserver.disconnect();
  resizeObserver.observe(currentTarget);
  resizeObserver.observe(currentRail);
  for (const child of Array.from(currentTarget.children)) {
    resizeObserver.observe(child);
  }
}

function unbind() {
  if (syncFrame) {
    window.cancelAnimationFrame(syncFrame);
    syncFrame = 0;
  }
  revealOnSync = false;
  endDrag();
  clearHideTimer();
  hovered = false;
  resizeObserver?.disconnect();
  resizeObserver = null;
  mutationObserver?.disconnect();
  mutationObserver = null;
  window.removeEventListener('resize', onWindowResize);
  if (currentTarget) {
    currentTarget.removeEventListener('scroll', onTargetScroll);
    currentTarget.removeAttribute('data-desktop-scrollbar');
    if (currentTarget.id === targetId) currentTarget.removeAttribute('id');
  }
  if (currentRail) {
    currentRail.classList.remove('is-scrollable', 'is-visible', 'is-hovered', 'is-dragging');
  }
  currentTarget = null;
  currentRail = null;
}

function bind(target: HTMLElement | null, rail: HTMLElement | null) {
  unbind();
  if (!target || !rail) return;
  currentTarget = target;
  currentRail = rail;
  if (!target.id) target.id = targetId;
  rail.setAttribute('aria-controls', target.id);
  target.setAttribute('data-desktop-scrollbar', '');
  target.addEventListener('scroll', onTargetScroll, { passive: true });
  window.addEventListener('resize', onWindowResize);

  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => requestSync(false));
    observeChildren();
  }
  if (typeof MutationObserver === 'function') {
    mutationObserver = new MutationObserver(() => {
      observeChildren();
      requestSync(false);
    });
    mutationObserver.observe(target, { childList: true });
  }

  syncMetrics();
}

watch(
  [enabled, () => props.target, railRef, () => props.insetTop, () => props.insetBottom],
  ([active, target, rail]) => {
    if (!active || !target || !rail) {
      unbind();
      return;
    }
    if (target === currentTarget && rail === currentRail) {
      requestSync(false);
      return;
    }
    bind(target, rail);
  },
  { immediate: true, flush: 'post' }
);

onBeforeUnmount(unbind);
</script>

<style scoped>
.desktop-scrollbar {
  position: absolute;
  inset: var(--scrollbar-inset-top, 8px) 0 var(--scrollbar-inset-bottom, 8px) auto;
  z-index: 25;
  width: 16px;
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  user-select: none;
  touch-action: none;
  contain: layout style;
  transition: opacity 280ms cubic-bezier(0.2, 0, 0, 1);
}

.desktop-scrollbar.is-scrollable {
  pointer-events: auto;
  visibility: visible;
}

.desktop-scrollbar.is-scrollable.is-visible,
.desktop-scrollbar.is-scrollable.is-hovered,
.desktop-scrollbar.is-scrollable:focus-visible,
.desktop-scrollbar.is-scrollable.is-dragging {
  opacity: 1;
  transition: opacity 110ms cubic-bezier(0.2, 0, 0, 1);
}

.desktop-scrollbar:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

.desktop-scrollbar-thumb {
  position: absolute;
  top: 0;
  right: 0;
  width: 100%;
  will-change: transform;
}

.desktop-scrollbar-thumb::before {
  content: '';
  position: absolute;
  inset: 0 3px 0 auto;
  width: 5px;
  border-radius: 9999px;
  background-color: color-mix(in oklab, var(--md-on-surface-variant) 20%, transparent);
  transition:
    width 160ms cubic-bezier(0.2, 0, 0, 1),
    background-color 160ms cubic-bezier(0.2, 0, 0, 1);
}

.desktop-scrollbar.is-hovered .desktop-scrollbar-thumb::before {
  width: 7px;
  background-color: color-mix(in oklab, var(--md-on-surface-variant) 34%, transparent);
}

.desktop-scrollbar.is-dragging .desktop-scrollbar-thumb::before {
  width: 7px;
  background-color: color-mix(in oklab, var(--md-on-surface-variant) 48%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  .desktop-scrollbar,
  .desktop-scrollbar-thumb::before {
    transition: none;
  }
}

html[data-window-controls="right"] .desktop-scrollbar {
  top: max(var(--scrollbar-inset-top, 8px), calc(var(--homura-window-titlebar-inset, 0px) + 4px));
}

html[data-window-controls="right"] .md-mobile-sheet-body-shell > .desktop-scrollbar,
html[data-window-controls="right"] .system-dialog-body-shell > .desktop-scrollbar {
  top: var(--scrollbar-inset-top, 8px);
}
</style>
