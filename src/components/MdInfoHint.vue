<template>
  <span class="md-info-hint">
    <MdIconButton
      ref="triggerRef"
      type="button"
      class="md-info-hint-trigger"
      :class="{ 'is-open': open }"
      :aria-label="t('{0}的说明', { 0: label })"
      :aria-expanded="open"
      :aria-controls="hintId"
      :aria-describedby="open ? hintId : undefined"
      @click.stop="onTriggerClick"
      @pointerenter="onTriggerPointerEnter"
      @pointerleave="onTriggerPointerLeave"
    >
      <MdIcon name="info" :size="16" />
    </MdIconButton>
    <Teleport :to="portalTarget">
      <div
        :id="hintId"
        ref="cardRef"
        class="md-info-hint-card"
        :class="[`is-${placement}`, { 'is-visible': visible }]"
        role="tooltip"
        :popover="hasPopover ? 'manual' : undefined"
        :hidden="!hasPopover && !open"
        @pointerenter="onCardPointerEnter"
        @pointerleave="onCardPointerLeave"
      >
        <div class="md-info-hint-body"><slot /></div>
      </div>
    </Teleport>
  </span>
</template>

<script lang="ts">
let activeHintClose: (() => void) | null = null;
</script>

<script setup lang="ts">
import { inject, nextTick, onBeforeUnmount, ref, shallowRef, useId } from 'vue';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import { useI18n } from '../composables/useI18n.ts';
import { settingsSelectBackKey } from '../composables/useSettingsTransition.ts';

defineProps({ label: { type: String, required: true } });
const { t } = useI18n();
const hintId = `md-info-hint-${useId()}`;
const open = ref(false);
const visible = ref(false);
const pinned = ref(false);
const placement = ref<'top' | 'bottom'>('bottom');
const triggerRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);
const cardRef = shallowRef<HTMLElement | null>(null);
const portalTarget = shallowRef<string | HTMLElement>('body');
const hasPopover = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;
const settingsBack = inject(settingsSelectBackKey, null);

const HOVER_OPEN_DELAY_MS = 180;
const HOVER_CLOSE_DELAY_MS = 140;
const LEAVE_DURATION_MS = 160;
const HOVER_CLICK_GRACE_MS = 300;
const CARD_GAP = 10;
const VIEWPORT_MARGIN = 12;

let hoverOpenTimer: number | undefined;
let hoverCloseTimer: number | undefined;
let closeAnimTimer: number | undefined;
let openedAt = 0;

const dismissFromSettings = () => close(true);

function clearTimers() {
  window.clearTimeout(hoverOpenTimer);
  window.clearTimeout(hoverCloseTimer);
  window.clearTimeout(closeAnimTimer);
  hoverOpenTimer = undefined;
  hoverCloseTimer = undefined;
  closeAnimTimer = undefined;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function placeCard() {
  const trigger = triggerRef.value?.button;
  const card = cardRef.value;
  if (!trigger || !card) return;
  const viewport = window.visualViewport;
  const leftEdge = (viewport?.offsetLeft ?? 0) + VIEWPORT_MARGIN;
  const topEdge = (viewport?.offsetTop ?? 0) + VIEWPORT_MARGIN;
  const rightEdge = leftEdge + (viewport?.width ?? window.innerWidth) - VIEWPORT_MARGIN * 2;
  const bottomEdge = topEdge + (viewport?.height ?? window.innerHeight) - VIEWPORT_MARGIN * 2;
  const anchor = trigger.getBoundingClientRect();
  const below = bottomEdge - anchor.bottom - CARD_GAP;
  const above = anchor.top - topEdge - CARD_GAP;

  card.style.maxWidth = `${Math.max(0, Math.min(280, rightEdge - leftEdge))}px`;
  card.style.maxHeight = `${Math.max(0, Math.max(below, above))}px`;

  const bounds = card.getBoundingClientRect();
  const placeBelow = below >= bounds.height || below >= above;
  placement.value = placeBelow ? 'bottom' : 'top';

  const anchorCenterX = anchor.left + anchor.width / 2;
  const idealLeft = anchorCenterX - bounds.width / 2;
  const left = Math.max(leftEdge, Math.min(idealLeft, rightEdge - bounds.width));
  const rawTop = placeBelow ? anchor.bottom + CARD_GAP : anchor.top - bounds.height - CARD_GAP;
  const top = Math.max(topEdge, Math.min(rawTop, bottomEdge - bounds.height));
  const arrowX = Math.max(16, Math.min(bounds.width - 16, anchorCenterX - left));

  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  card.style.setProperty('--hint-arrow-x', `${arrowX}px`);
  card.style.transformOrigin = `${arrowX}px ${placeBelow ? '0px' : '100%'}`;
}

async function openCard(options: { pin: boolean; focusTrigger: boolean }) {
  clearTimers();
  if (activeHintClose && activeHintClose !== closeImmediate) {
    activeHintClose();
  }
  activeHintClose = closeImmediate;

  // 旧 WebView 走固定定位；原生 dialog 内的说明仍留在同一顶层表面中。
  portalTarget.value = triggerRef.value?.button?.closest('dialog') ?? 'body';
  if (options.pin) settingsBack?.value?.();
  if (options.focusTrigger) triggerRef.value?.button?.focus({ preventScroll: true });

  pinned.value = options.pin;
  open.value = true;
  visible.value = false;
  openedAt = performance.now();

  await nextTick();
  if (!open.value || !cardRef.value || !triggerRef.value?.button?.isConnected) return;
  if (hasPopover && !cardRef.value.matches(':popover-open')) {
    cardRef.value.showPopover();
  }
  placeCard();
  // 强制回流以保证首次打开时能从初始状态平滑过渡到可见状态
  void cardRef.value.offsetWidth;
  visible.value = true;

  if (settingsBack) settingsBack.value = dismissFromSettings;
  document.addEventListener('pointerdown', onOutsidePointer, true);
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('keydown', onKeydown, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onViewportChange);
  window.visualViewport?.addEventListener('resize', onViewportChange);
  window.visualViewport?.addEventListener('scroll', onViewportChange);
}

function removeListeners() {
  document.removeEventListener('pointerdown', onOutsidePointer, true);
  document.removeEventListener('focusin', onFocusIn);
  document.removeEventListener('keydown', onKeydown, true);
  window.removeEventListener('scroll', onScroll, true);
  window.removeEventListener('resize', onViewportChange);
  window.visualViewport?.removeEventListener('resize', onViewportChange);
  window.visualViewport?.removeEventListener('scroll', onViewportChange);
  if (settingsBack?.value === dismissFromSettings) settingsBack.value = null;
}

function finishClose() {
  open.value = false;
  visible.value = false;
  pinned.value = false;
  if (activeHintClose === closeImmediate) activeHintClose = null;
  if (hasPopover && cardRef.value?.matches(':popover-open')) {
    cardRef.value.hidePopover();
  }
}

function closeImmediate() {
  clearTimers();
  removeListeners();
  finishClose();
}

function close(restoreFocus = false) {
  window.clearTimeout(hoverOpenTimer);
  window.clearTimeout(hoverCloseTimer);
  hoverOpenTimer = undefined;
  hoverCloseTimer = undefined;
  if (!open.value) return;

  removeListeners();
  pinned.value = false;
  visible.value = false;
  if (restoreFocus) triggerRef.value?.button?.focus({ preventScroll: true });

  if (prefersReducedMotion()) {
    finishClose();
    return;
  }
  window.clearTimeout(closeAnimTimer);
  closeAnimTimer = window.setTimeout(() => {
    closeAnimTimer = undefined;
    if (!visible.value) finishClose();
  }, LEAVE_DURATION_MS);
}

function onTriggerClick() {
  window.clearTimeout(hoverOpenTimer);
  window.clearTimeout(hoverCloseTimer);
  hoverOpenTimer = undefined;
  hoverCloseTimer = undefined;

  if (open.value) {
    // 鼠标刚悬停展开后紧接着点击，转为锁定展开，避免刚打开就被点关
    if (!pinned.value && performance.now() - openedAt < HOVER_CLICK_GRACE_MS) {
      pinned.value = true;
      return;
    }
    close();
    return;
  }
  void openCard({ pin: true, focusTrigger: true });
}

function onTriggerPointerEnter(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return;
  window.clearTimeout(hoverCloseTimer);
  hoverCloseTimer = undefined;
  if (open.value && visible.value) return;
  window.clearTimeout(hoverOpenTimer);
  hoverOpenTimer = window.setTimeout(() => {
    hoverOpenTimer = undefined;
    void openCard({ pin: false, focusTrigger: false });
  }, HOVER_OPEN_DELAY_MS);
}

function onTriggerPointerLeave(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return;
  window.clearTimeout(hoverOpenTimer);
  hoverOpenTimer = undefined;
  if (!open.value || pinned.value) return;
  scheduleHoverClose();
}

function onCardPointerEnter(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return;
  window.clearTimeout(hoverCloseTimer);
  hoverCloseTimer = undefined;
}

function onCardPointerLeave(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return;
  if (!open.value || pinned.value) return;
  scheduleHoverClose();
}

function scheduleHoverClose() {
  window.clearTimeout(hoverCloseTimer);
  hoverCloseTimer = window.setTimeout(() => {
    hoverCloseTimer = undefined;
    if (!pinned.value) close();
  }, HOVER_CLOSE_DELAY_MS);
}

function isInside(target: EventTarget | null) {
  return target instanceof Node && (triggerRef.value?.button?.contains(target) || cardRef.value?.contains(target));
}

function onOutsidePointer(event: PointerEvent) {
  if (!isInside(event.target)) close();
}

function onFocusIn(event: FocusEvent) {
  if (!isInside(event.target)) close();
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close(true);
  } else if (event.key === 'Tab') close();
}

function onScroll(event: Event) {
  if (!(event.target instanceof Node) || !cardRef.value?.contains(event.target)) close();
}

function onViewportChange() {
  close();
}

onBeforeUnmount(() => closeImmediate());
</script>

<style scoped>
.md-info-hint {
  display: inline-flex;
  flex: none;
  align-items: center;
  vertical-align: middle;
}

.md-info-hint-trigger {
  --icon-button-background: transparent;
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
  transition: color 180ms var(--md-ease-emphasized), background-color 180ms var(--md-ease-emphasized);
}

/* 保持 22px 视觉紧凑度，同时用隐形热区扩展到 36px 方便点按 */
.md-info-hint-trigger::after {
  content: '';
  position: absolute;
  inset: -7px;
  border-radius: 50%;
}

.md-info-hint-trigger.is-open {
  --icon-button-background: transparent;
  color: var(--md-primary);
}

.md-info-hint-trigger:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.md-info-hint-card {
  --hint-surface: var(--md-surface);
  --hint-border: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  --hint-arrow-x: 24px;
  position: fixed;
  inset: auto;
  z-index: 50;
  box-sizing: border-box;
  width: max-content;
  max-width: min(280px, calc(100vw - 24px));
  margin: 0;
  padding: 0;
  overflow: visible;
  border: 1px solid var(--hint-border);
  border-radius: 14px;
  background: var(--hint-surface);
  color: var(--md-on-surface);
  box-shadow:
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 18%, transparent),
    0 12px 28px -8px color-mix(in oklab, var(--md-shadow-color-soft) 28%, transparent);
  opacity: 0;
  transform: translate3d(0, 4px, 0) scale(0.96);
  pointer-events: none;
  transition:
    opacity 160ms var(--md-ease-emphasized),
    transform 180ms var(--md-ease-emphasized);
}

.md-info-hint-card.is-top {
  transform: translate3d(0, -4px, 0) scale(0.96);
}

.md-info-hint-card.is-visible {
  opacity: 1;
  transform: translate3d(0, 0, 0) scale(1);
  pointer-events: auto;
}

/* 仅保留凸出卡片外侧的半三角，磨砂玻璃模式下不会与卡片内部重叠产生接缝 */
.md-info-hint-card::before {
  content: '';
  position: absolute;
  left: calc(var(--hint-arrow-x) - 5px);
  width: 10px;
  height: 10px;
  box-sizing: border-box;
  background: var(--hint-surface);
  pointer-events: none;
}

.md-info-hint-card.is-bottom::before {
  top: -5px;
  border-top: 1px solid var(--hint-border);
  border-left: 1px solid var(--hint-border);
  clip-path: polygon(0 0, 100% 0, 0 100%);
  transform: rotate(45deg);
}

.md-info-hint-card.is-top::before {
  bottom: -5px;
  border-right: 1px solid var(--hint-border);
  border-bottom: 1px solid var(--hint-border);
  clip-path: polygon(100% 100%, 100% 0, 0 100%);
  transform: rotate(45deg);
}

.md-info-hint-body {
  max-height: inherit;
  padding: 10px 14px;
  overflow: auto;
  overscroll-behavior: contain;
  font-size: 12px;
  font-weight: 400;
  line-height: 1.6;
  letter-spacing: normal;
  text-align: start;
  white-space: normal;
  overflow-wrap: anywhere;
}

.md-info-hint-body :deep(p) {
  margin: 0;
}

.md-info-hint-body :deep(p + p) {
  margin-top: 6px;
}

:global(html[data-mode="dark"]) .md-info-hint-card {
  --hint-surface: var(--md-surface-high);
  --hint-border: color-mix(in oklab, var(--md-outline-variant) 68%, transparent);
}

:global(html[data-surface-material="frosted"]) .md-info-hint-card {
  --hint-surface: var(--md-glass-sheet);
  --hint-border: var(--md-glass-border);
  -webkit-backdrop-filter: var(--md-glass-blur-sheet);
  backdrop-filter: var(--md-glass-blur-sheet);
}

@media (hover: hover) and (pointer: fine) {
  .md-info-hint-trigger:hover {
    --icon-button-background: color-mix(in oklab, var(--md-surface-high) 70%, transparent);
    background: color-mix(in oklab, var(--md-surface-high) 70%, transparent);
    color: var(--md-primary);
  }
}

@media (prefers-reduced-motion: reduce) {
  .md-info-hint-trigger,
  .md-info-hint-card {
    transition: none;
  }

  .md-info-hint-card,
  .md-info-hint-card.is-top {
    transform: none;
  }
}
</style>
