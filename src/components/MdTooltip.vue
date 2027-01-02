<template>
  <span
    ref="anchorRef"
    class="md-tooltip-anchor"
    @pointerenter="onPointerEnter"
    @pointerleave="onPointerLeave"
    @pointerdown.capture="onPointerDown"
    @focusin="onFocusIn"
    @focusout="onFocusOut"
  >
    <slot />
    <Teleport :to="portalTarget">
      <span
        v-if="open"
        ref="bubbleRef"
        class="md-tooltip-bubble"
        :class="[`is-${resolvedPlacement}`, { 'is-visible': visible }]"
        role="tooltip"
        aria-hidden="true"
        :popover="popoverSupported ? 'manual' : undefined"
      >
        <MdFadeText>{{ label }}</MdFadeText>
      </span>
    </Teleport>
  </span>
</template>

<script lang="ts">
let activeTooltipClose: (() => void) | null = null;
</script>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { prefersReducedMotion } from '../services/spring.ts';
import MdFadeText from './MdFadeText.vue';

type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

const props = withDefaults(defineProps<{
  label?: string;
  placement?: TooltipPlacement;
  disabled?: boolean;
  delay?: number;
}>(), {
  label: '',
  placement: 'bottom',
  disabled: false,
  delay: 360
});

const VIEWPORT_MARGIN = 8;
const LEAVE_DURATION_MS = 140;

const anchorRef = shallowRef<HTMLElement | null>(null);
const bubbleRef = shallowRef<HTMLElement | null>(null);
const portalTarget = shallowRef<string | HTMLElement>('body');
const open = ref(false);
const visible = ref(false);
const resolvedPlacement = ref<TooltipPlacement>(props.placement);
const hasPopover = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;
const popoverSupported = ref(hasPopover);

let hoverTimer: number | undefined;
let closeTimer: number | undefined;
let popoverShown = false;
let openSeq = 0;

function isPopoverOpen(el: HTMLElement | null): boolean {
  if (!el) return false;
  try {
    return el.matches(':popover-open');
  } catch {
    return popoverShown;
  }
}

function clearTimers() {
  if (typeof window === 'undefined') return;
  window.clearTimeout(hoverTimer);
  window.clearTimeout(closeTimer);
  hoverTimer = undefined;
  closeTimer = undefined;
}

function getTriggerElement(): HTMLElement | null {
  const anchor = anchorRef.value;
  if (!anchor) return null;
  const child = anchor.firstElementChild;
  return child instanceof HTMLElement ? child : anchor;
}

function isTriggerDisabled(): boolean {
  const trigger = getTriggerElement();
  if (!trigger) return true;
  if (trigger.matches(':disabled') || trigger.getAttribute('aria-disabled') === 'true') return true;
  return false;
}

function canShow(): boolean {
  return !props.disabled && Boolean(props.label?.trim()) && !isTriggerDisabled();
}

function addGlobalListeners() {
  document.addEventListener('keydown', onKeydown, true);
  window.addEventListener('scroll', onViewportChange, true);
  window.addEventListener('resize', onViewportChange);
  window.visualViewport?.addEventListener('resize', onViewportChange);
  window.visualViewport?.addEventListener('scroll', onViewportChange);
}

function removeGlobalListeners() {
  document.removeEventListener('keydown', onKeydown, true);
  window.removeEventListener('scroll', onViewportChange, true);
  window.removeEventListener('resize', onViewportChange);
  window.visualViewport?.removeEventListener('resize', onViewportChange);
  window.visualViewport?.removeEventListener('scroll', onViewportChange);
}

function placeBubble() {
  const trigger = getTriggerElement();
  const bubble = bubbleRef.value;
  if (!trigger || !bubble) return;

  const viewport = window.visualViewport;
  const leftEdge = (viewport?.offsetLeft ?? 0) + VIEWPORT_MARGIN;
  const topEdge = (viewport?.offsetTop ?? 0) + VIEWPORT_MARGIN;
  const rightEdge = leftEdge + (viewport?.width ?? window.innerWidth) - VIEWPORT_MARGIN * 2;
  const bottomEdge = topEdge + (viewport?.height ?? window.innerHeight) - VIEWPORT_MARGIN * 2;

  const anchor = trigger.getBoundingClientRect();
  const bounds = bubble.getBoundingClientRect();
  const gapFor = (dir: TooltipPlacement) => (dir === 'top' ? 8 : 6);

  let dir: TooltipPlacement = props.placement;
  if (dir === 'bottom' || dir === 'top') {
    const below = bottomEdge - anchor.bottom - gapFor('bottom');
    const above = anchor.top - topEdge - gapFor('top');
    if (dir === 'bottom' && below < bounds.height && above > below) dir = 'top';
    else if (dir === 'top' && above < bounds.height && below > above) dir = 'bottom';
  } else {
    const rightSpace = rightEdge - anchor.right - gapFor('right');
    const leftSpace = anchor.left - leftEdge - gapFor('left');
    if (dir === 'right' && rightSpace < bounds.width && leftSpace > rightSpace) dir = 'left';
    else if (dir === 'left' && leftSpace < bounds.width && rightSpace > leftSpace) dir = 'right';
  }
  resolvedPlacement.value = dir;

  let left = 0;
  let top = 0;
  if (dir === 'bottom' || dir === 'top') {
    const idealLeft = anchor.left + anchor.width / 2 - bounds.width / 2;
    left = Math.max(leftEdge, Math.min(idealLeft, rightEdge - bounds.width));
    const rawTop = dir === 'bottom'
      ? anchor.bottom + gapFor('bottom')
      : anchor.top - bounds.height - gapFor('top');
    top = Math.max(topEdge, Math.min(rawTop, bottomEdge - bounds.height));
  } else {
    const idealTop = anchor.top + anchor.height / 2 - bounds.height / 2;
    top = Math.max(topEdge, Math.min(idealTop, bottomEdge - bounds.height));
    const rawLeft = dir === 'right'
      ? anchor.right + gapFor('right')
      : anchor.left - bounds.width - gapFor('left');
    left = Math.max(leftEdge, Math.min(rawLeft, rightEdge - bounds.width));
  }

  bubble.style.left = `${Math.round(left)}px`;
  bubble.style.top = `${Math.round(top)}px`;
}

async function openBubble() {
  if (!canShow()) return;
  const seq = ++openSeq;
  clearTimers();
  if (activeTooltipClose && activeTooltipClose !== closeImmediate) {
    activeTooltipClose();
  }
  activeTooltipClose = closeImmediate;

  // 原生 <dialog> 内的气泡挂载到所在 dialog，确保处于同一顶层表面
  portalTarget.value = anchorRef.value?.closest('dialog') ?? 'body';
  open.value = true;
  visible.value = false;

  await nextTick();
  if (seq !== openSeq || !open.value || !bubbleRef.value || !anchorRef.value?.isConnected || !canShow()) {
    if (seq === openSeq) closeImmediate();
    return;
  }
  if (popoverSupported.value && !popoverShown && !isPopoverOpen(bubbleRef.value)) {
    try {
      bubbleRef.value.showPopover();
      popoverShown = true;
    } catch {
      // 某些旧 WebView 或未连接节点可能拒绝 showPopover，移除 popover 属性退回固定定位
      popoverSupported.value = false;
      await nextTick();
      if (seq !== openSeq || !open.value || !bubbleRef.value || !anchorRef.value?.isConnected || !canShow()) {
        if (seq === openSeq) closeImmediate();
        return;
      }
    }
  }
  placeBubble();
  void bubbleRef.value.offsetWidth;
  visible.value = true;
  addGlobalListeners();
}

function finishClose() {
  if (popoverSupported.value && bubbleRef.value && (popoverShown || isPopoverOpen(bubbleRef.value))) {
    try {
      bubbleRef.value.hidePopover();
    } catch {}
  }
  popoverShown = false;
  open.value = false;
  visible.value = false;
  if (activeTooltipClose === closeImmediate) activeTooltipClose = null;
}

function closeImmediate() {
  openSeq++;
  clearTimers();
  removeGlobalListeners();
  finishClose();
}

function close() {
  openSeq++;
  if (typeof window !== 'undefined') {
    window.clearTimeout(hoverTimer);
    hoverTimer = undefined;
  }
  if (!open.value) return;
  removeGlobalListeners();
  visible.value = false;

  if (prefersReducedMotion()) {
    finishClose();
    return;
  }
  window.clearTimeout(closeTimer);
  closeTimer = window.setTimeout(() => {
    closeTimer = undefined;
    if (!visible.value) finishClose();
  }, LEAVE_DURATION_MS);
}

function onPointerEnter(event: PointerEvent) {
  if (!event.isTrusted || event.pointerType !== 'mouse' || !canShow()) return;
  if (open.value && visible.value) return;
  window.clearTimeout(closeTimer);
  closeTimer = undefined;
  window.clearTimeout(hoverTimer);
  const delay = Math.max(0, props.delay);
  if (delay === 0) {
    void openBubble();
    return;
  }
  hoverTimer = window.setTimeout(() => {
    hoverTimer = undefined;
    void openBubble();
  }, delay);
}

function onPointerLeave(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return;
  close();
}

function onPointerDown() {
  closeImmediate();
}

function onFocusIn(event: FocusEvent) {
  if (!canShow()) return;
  const target = event.target instanceof HTMLElement ? event.target : null;
  let isFocusVisible = false;
  if (target) {
    try {
      isFocusVisible = target.matches(':focus-visible');
    } catch {
      isFocusVisible = false;
    }
  }
  if (!isFocusVisible) return;
  void openBubble();
}

function onFocusOut(event: FocusEvent) {
  const next = event.relatedTarget;
  if (next instanceof Node && anchorRef.value?.contains(next)) return;
  close();
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') closeImmediate();
}

function onViewportChange() {
  closeImmediate();
}

watch(() => props.disabled, disabled => {
  if (disabled) closeImmediate();
});

watch(() => props.label, label => {
  if (!label?.trim()) {
    closeImmediate();
  } else if (open.value && visible.value) {
    void nextTick(() => placeBubble());
  }
});

watch(() => props.placement, next => {
  resolvedPlacement.value = next;
  if (open.value && visible.value) void nextTick(() => placeBubble());
});

onBeforeUnmount(() => closeImmediate());
</script>

<style scoped>
.md-tooltip-anchor {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
}

.md-tooltip-anchor > :deep(button:disabled) {
  pointer-events: none;
}

.md-tooltip-bubble {
  position: fixed;
  inset: auto;
  z-index: 65;
  box-sizing: border-box;
  width: max-content;
  max-width: min(280px, calc(100vw - 16px));
  margin: 0;
  padding: 5px 10px;
  border: 0;
  border-radius: 10px;
  background: color-mix(in oklab, var(--md-on-surface) 90%, var(--md-surface));
  color: var(--md-surface);
  font-size: 12px;
  font-weight: 550;
  line-height: 16px;
  opacity: 0;
  pointer-events: none;
  transform: translate3d(0, -3px, 0);
  transition:
    opacity 140ms var(--md-ease-emphasized),
    transform 140ms var(--md-ease-emphasized);
}

.md-tooltip-bubble.is-top {
  transform: translate3d(0, 3px, 0);
}

.md-tooltip-bubble.is-left {
  transform: translate3d(3px, 0, 0);
}

.md-tooltip-bubble.is-right {
  transform: translate3d(-3px, 0, 0);
}

.md-tooltip-bubble.is-visible {
  opacity: 1;
  transform: translate3d(0, 0, 0);
}

@media (prefers-reduced-motion: reduce) {
  .md-tooltip-bubble {
    transition: none;
    transform: none;
  }

  .md-tooltip-bubble.is-top,
  .md-tooltip-bubble.is-left,
  .md-tooltip-bubble.is-right {
    transform: none;
  }
}
</style>
