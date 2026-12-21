<template>
  <Teleport to="body" :disabled="inline">
    <div
      ref="viewportRef"
      class="md-toast-viewport"
      :class="{ 'is-inline': inline, 'is-below-reader-topbar': !inline && belowReaderTopbar }"
      :popover="!inline && hasPopover ? 'manual' : undefined"
      role="region"
      :aria-label="t('系统提示')"
    >
      <TransitionGroup
        name="md-toast-item"
        tag="div"
        class="md-toast-stack"
        @before-leave="onBeforeLeave"
        @after-leave="onAfterLeave"
      >
        <div
          v-for="item in visibleItems"
          :key="item.id"
          class="md-toast"
          :class="[
            `is-${item.tone}`,
            `is-accent-${item.accent}`,
            {
              'is-card': Boolean(item.description),
              'has-controls': Boolean(item.action || item.showClose),
              'is-dragging': draggingId === item.id
            }
          ]"
          :role="item.tone === 'error' ? 'alert' : 'status'"
          :aria-live="item.tone === 'error' ? 'assertive' : 'polite'"
          aria-atomic="true"
          @pointerenter="onPointerEnter(item.id, $event)"
          @pointerleave="onPointerLeave(item.id, $event)"
          @focusin="onFocusIn(item.id)"
          @focusout="onFocusOut(item.id, $event)"
          @pointerdown="onPointerDown(item, $event)"
          @pointermove="onPointerMove(item.id, $event)"
          @pointerup="onPointerEnd(item.id, $event)"
          @pointercancel="onPointerCancel(item.id, $event)"
        >
          <span v-if="item.tone === 'loading'" class="md-toast-spinner" aria-hidden="true"></span>
          <MdIcon
            v-else
            :name="toneIcon(item.tone)"
            :size="18"
            :filled="item.tone === 'success'"
            class="md-toast-icon"
            aria-hidden="true"
          />
          <div class="md-toast-body">
            <p class="md-toast-title">{{ item.title }}</p>
            <p v-if="item.description" class="md-toast-desc">{{ item.description }}</p>
            <div v-if="item.description && item.action" class="md-toast-card-actions">
              <button
                type="button"
                class="md-toast-action"
                @click="onActionClick(item)"
              >
                {{ item.action.label }}
              </button>
            </div>
          </div>
          <div v-if="(!item.description && item.action) || item.showClose" class="md-toast-controls">
            <button
              v-if="!item.description && item.action"
              type="button"
              class="md-toast-action"
              @click="onActionClick(item)"
            >
              {{ item.action.label }}
            </button>
            <button
              v-if="item.showClose"
              type="button"
              class="md-toast-close"
              :aria-label="t('关闭')"
              @click="onDismissClick(item.id)"
            >
              <MdIcon name="close" :size="16" aria-hidden="true" />
            </button>
          </div>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 全局 Toast 视口组件
   ----------------------------------------------------------------------------
   借助 manual popover 进入浏览器 Top Layer，确保浮在所有原生 modal <dialog>
   之上；新 dialog 打开时自动重提层级。不支持 popover 的环境回退 z-index: 65。
   ========================================================================== */

import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';
import { useToastStore, type ToastRecord, type ToastTone } from '../stores/toast.ts';

const props = defineProps<{
  belowReaderTopbar?: boolean;
  inline?: boolean;
  previewItems?: ToastRecord[];
}>();

const { t } = useI18n();
const toastStore = useToastStore();
const isPreview = computed(() => props.previewItems !== undefined);
const visibleItems = computed(() => props.previewItems ?? toastStore.items);
const viewportRef = shallowRef<HTMLElement | null>(null);
const draggingId = ref<string | null>(null);
const hasPopover = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;

const SWIPE_DISMISS_THRESHOLD = 36;
const swipeState = {
  id: null as string | null,
  pointerId: null as number | null,
  startY: 0,
  deltaY: 0,
  el: null as HTMLElement | null
};

let dialogObserver: MutationObserver | null = null;

function toneIcon(tone: ToastTone): string {
  switch (tone) {
    case 'success':
      return 'check_circle';
    case 'warning':
      return 'warning';
    case 'error':
      return 'error';
    default:
      return 'info';
  }
}

function promoteToTopLayer(force = false) {
  if (props.inline || isPreview.value) return;
  const el = viewportRef.value;
  if (!el || !hasPopover || toastStore.items.length === 0) return;
  let isOpen = false;
  try {
    isOpen = el.matches(':popover-open');
  } catch {
    // 忽略旧内核状态异常
  }
  // 已在 Top Layer 且无新弹窗遮挡时不重复 hide/show，避免 WebKit 重建合成层闪烁
  if (isOpen && !force) return;
  if (isOpen) {
    try {
      el.hidePopover();
    } catch {
      // 忽略旧内核状态异常
    }
  }
  try {
    el.showPopover();
  } catch {
    // 降级为普通 fixed z-index: 65
  }
}

function hideFromTopLayer() {
  const el = viewportRef.value;
  if (!el || !hasPopover) return;
  try {
    if (el.matches(':popover-open')) el.hidePopover();
  } catch {
    // 忽略已关闭状态
  }
}

function onBeforeLeave(el: Element) {
  if (!(el instanceof HTMLElement)) return;
  // 锁定退场项当前坐标与宽度，防止脱离文档流后跳回顶部重叠闪烁
  const top = el.offsetTop;
  el.style.top = `${top}px`;
  el.style.left = `${el.offsetLeft}px`;
  el.style.width = `${el.offsetWidth}px`;
  el.style.pointerEvents = 'none';
  // 底部/中段退场原地轻缩淡出，顶部/单条退场顺势上收避免与补位项迎面相撞
  el.classList.toggle('is-leaving-lower', top > 4);
}

function onAfterLeave() {
  if (props.inline || isPreview.value) return;
  if (toastStore.items.length === 0) hideFromTopLayer();
}

function onPointerEnter(id: string, event: PointerEvent) {
  if (isPreview.value) return;
  if (event.pointerType === 'mouse') toastStore.pause(id);
}

function onPointerLeave(id: string, event: PointerEvent) {
  if (isPreview.value) return;
  if (event.pointerType === 'mouse') toastStore.resume(id);
}

function onFocusIn(id: string) {
  if (isPreview.value) return;
  toastStore.pause(id);
}

function onFocusOut(id: string, event: FocusEvent) {
  if (isPreview.value) return;
  const current = event.currentTarget as HTMLElement | null;
  const next = event.relatedTarget as Node | null;
  if (current && next && current.contains(next)) return;
  toastStore.resume(id);
}

function onDismissClick(id: string) {
  if (isPreview.value) return;
  toastStore.dismiss(id);
}

function onActionClick(item: ToastRecord) {
  if (isPreview.value) return;
  const action = item.action;
  if (!action) return;
  const dismissAfter = action.dismissOnClick !== false;
  try {
    void action.onClick();
  } finally {
    if (dismissAfter) toastStore.dismiss(item.id);
  }
}

function resetSwipe(el: HTMLElement | null) {
  if (el) {
    el.style.transform = '';
    el.style.opacity = '';
  }
  swipeState.id = null;
  swipeState.pointerId = null;
  swipeState.startY = 0;
  swipeState.deltaY = 0;
  swipeState.el = null;
  draggingId.value = null;
}

function onPointerDown(item: ToastRecord, event: PointerEvent) {
  if (isPreview.value) return;
  if (!item.dismissible || event.pointerType === 'mouse') return;
  const target = event.target as Element | null;
  if (target?.closest('button')) return;
  const el = event.currentTarget as HTMLElement | null;
  if (!el) return;
  swipeState.id = item.id;
  swipeState.pointerId = event.pointerId;
  swipeState.startY = event.clientY;
  swipeState.deltaY = 0;
  swipeState.el = el;
  toastStore.pause(item.id);
  try {
    el.setPointerCapture(event.pointerId);
  } catch {
    // 忽略不支持 pointer capture 的环境
  }
}

function onPointerMove(id: string, event: PointerEvent) {
  if (swipeState.id !== id || swipeState.pointerId !== event.pointerId || !swipeState.el) return;
  const rawDelta = event.clientY - swipeState.startY;
  // 只响应向上轻滑关闭，轻微下拉给阻尼回弹感
  const offset = rawDelta < 0 ? rawDelta : Math.min(rawDelta * 0.16, 10);
  swipeState.deltaY = rawDelta;
  if (Math.abs(rawDelta) > 4) draggingId.value = id;
  swipeState.el.style.transform = `translate3d(0, ${offset}px, 0)`;
  if (rawDelta < 0) {
    const progress = Math.min(1, Math.abs(rawDelta) / (SWIPE_DISMISS_THRESHOLD * 2));
    swipeState.el.style.opacity = String(Math.max(0.35, 1 - progress * 0.65));
  } else {
    swipeState.el.style.opacity = '';
  }
}

function onPointerEnd(id: string, event: PointerEvent) {
  if (swipeState.id !== id || swipeState.pointerId !== event.pointerId) return;
  const shouldDismiss = swipeState.deltaY <= -SWIPE_DISMISS_THRESHOLD;
  const el = swipeState.el;
  try {
    el?.releasePointerCapture(event.pointerId);
  } catch {
    // 忽略已释放
  }
  resetSwipe(el);
  if (shouldDismiss) toastStore.dismiss(id);
  else toastStore.resume(id);
}

function onPointerCancel(id: string, event: PointerEvent) {
  if (swipeState.id !== id || swipeState.pointerId !== event.pointerId) return;
  resetSwipe(swipeState.el);
  toastStore.resume(id);
}

watch(
  () => toastStore.topLayerSignal,
  () => {
    void nextTick(() => {
      promoteToTopLayer();
    });
  }
);

watch(
  () => toastStore.items.length,
  length => {
    if (length > 0) {
      void nextTick(() => promoteToTopLayer());
    }
  }
);

onMounted(() => {
  if (props.inline || isPreview.value) return;
  if (toastStore.items.length > 0) promoteToTopLayer();
  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    dialogObserver = new MutationObserver(mutations => {
      if (toastStore.items.length === 0) return;
      for (const mutation of mutations) {
        const target = mutation.target;
        if (target instanceof HTMLDialogElement && target.open) {
          promoteToTopLayer(true);
          break;
        }
      }
    });
    dialogObserver.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['open']
    });
  }
});

onBeforeUnmount(() => {
  dialogObserver?.disconnect();
  dialogObserver = null;
  resetSwipe(swipeState.el);
  hideFromTopLayer();
});
</script>

<style scoped>
.md-toast-viewport {
  position: fixed;
  z-index: 65;
  inset: calc(max(var(--homura-safe-top, 0px), var(--homura-window-titlebar-inset, 0px)) + 16px) 0 auto 0;
  width: 100%;
  max-width: 100%;
  margin: 0;
  padding: 0 16px;
  border: 0;
  background: transparent;
  color: inherit;
  overflow: visible;
  pointer-events: none;
  display: flex;
  justify-content: center;
  transition: top 220ms var(--md-ease-emphasized);
}

.md-toast-viewport.is-inline {
  position: static;
  inset: auto;
  width: 100%;
  padding: 0;
  pointer-events: auto;
}

.md-toast-viewport.is-inline .md-toast-stack {
  width: 100%;
}

.md-toast-viewport.is-below-reader-topbar {
  top: calc(max(var(--homura-safe-top, 0px), var(--homura-window-titlebar-inset, 0px)) + 74px);
}

@media (min-width: 900px) {
  .md-toast-viewport.is-below-reader-topbar {
    top: calc(max(var(--homura-safe-top, 0px), var(--homura-window-titlebar-inset, 0px)) + 80px);
  }
}

.md-toast-viewport:not(:popover-open):has(.md-toast-stack:empty) {
  display: none;
}

.md-toast-stack {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  width: min(440px, 100%);
  pointer-events: none;
}

.md-toast {
  position: relative;
  z-index: 1;
  pointer-events: auto;
  display: inline-flex;
  transform-origin: center top;
  will-change: transform, opacity;
  align-items: center;
  gap: 9px;
  max-width: 100%;
  min-height: 40px;
  padding: 8px 14px;
  border-radius: 999px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 56%, transparent);
  box-shadow:
    0 6px 16px -6px color-mix(in oklab, var(--md-shadow-color) 9%, transparent),
    0 2px 5px -2px color-mix(in oklab, var(--md-shadow-color-soft) 12%, transparent);
  touch-action: pan-x;
  user-select: none;
}

[data-mode="dark"] .md-toast {
  background: var(--md-surface-high);
  border-color: color-mix(in oklab, var(--md-outline-variant) 72%, transparent);
  box-shadow:
    0 8px 18px -6px color-mix(in oklab, var(--md-shadow-color) 24%, transparent),
    0 2px 5px -2px color-mix(in oklab, var(--md-shadow-color-soft) 22%, transparent);
}

.md-toast.has-controls:not(.is-card) {
  padding: 5px 8px 5px 14px;
}

.md-toast.is-card {
  width: 100%;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 12px 12px 14px;
  border-radius: 18px;
}

.md-toast.is-dragging {
  transition: none !important;
}

[data-surface-material="frosted"] .md-toast {
  background: var(--md-glass-surface-strong);
  border-color: var(--md-glass-border);
  -webkit-backdrop-filter: var(--md-glass-blur);
  backdrop-filter: var(--md-glass-blur);
}

[data-android-webview][data-surface-material="frosted"] .md-toast {
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}

.md-toast.is-success.is-accent-primary {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  border-color: color-mix(in oklab, var(--md-primary) 22%, transparent);
}

[data-surface-material="frosted"] .md-toast.is-success.is-accent-primary {
  background: color-mix(in oklab, var(--md-primary-container) 90%, transparent);
}

.md-toast.is-warning {
  background: var(--md-warning-container);
  color: var(--md-on-warning-container);
  border-color: color-mix(in oklab, var(--md-warning) 26%, transparent);
}

[data-surface-material="frosted"] .md-toast.is-warning {
  background: color-mix(in oklab, var(--md-warning-container) 92%, transparent);
}

.md-toast.is-error {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  border-color: color-mix(in oklab, var(--md-error) 34%, transparent);
}

[data-surface-material="frosted"] .md-toast.is-error {
  background: color-mix(in oklab, var(--md-error-container) 92%, transparent);
}

.md-toast-icon {
  flex: none;
  color: var(--md-on-surface-variant);
}

.md-toast.is-success .md-toast-icon {
  color: var(--md-primary);
}

.md-toast.is-success.is-accent-primary .md-toast-icon {
  color: var(--md-primary);
}

.md-toast.is-warning .md-toast-icon {
  color: var(--md-warning);
}

.md-toast.is-error .md-toast-icon {
  color: var(--md-error);
}

.md-toast-spinner {
  width: 16px;
  height: 16px;
  flex: none;
  border: 2px solid color-mix(in oklab, var(--md-primary) 26%, transparent);
  border-top-color: var(--md-primary);
  border-radius: 50%;
  animation: md-toast-spin 720ms linear infinite;
}

.md-toast.is-card .md-toast-icon,
.md-toast.is-card .md-toast-spinner {
  margin-top: 1px;
}

.md-toast-body {
  min-width: 0;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.md-toast.is-card .md-toast-body {
  gap: 4px;
}

.md-toast-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.md-toast.is-card .md-toast-title {
  white-space: normal;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.md-toast-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--md-on-surface-variant);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  word-break: break-word;
}

.md-toast.is-warning .md-toast-desc {
  color: color-mix(in oklab, var(--md-on-warning-container) 76%, transparent);
}

.md-toast.is-error .md-toast-desc {
  color: color-mix(in oklab, var(--md-on-error-container) 76%, transparent);
}

.md-toast.is-success.is-accent-primary .md-toast-desc {
  color: color-mix(in oklab, var(--md-on-primary-container) 76%, transparent);
}

.md-toast-card-actions {
  display: flex;
  align-items: center;
  margin-top: 4px;
}

.md-toast-controls {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: 4px;
}

.md-toast.is-card .md-toast-controls {
  margin-top: -4px;
  margin-right: -2px;
  margin-left: 2px;
}

.md-toast-action {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--md-primary);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  padding: 7px 10px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 160ms var(--md-ease-emphasized);
}

.md-toast.is-card .md-toast-action {
  padding: 6px 12px;
  background: color-mix(in oklab, currentColor 11%, transparent);
}

.md-toast.is-warning .md-toast-action {
  color: var(--md-warning);
}

.md-toast.is-error .md-toast-action {
  color: var(--md-error);
}

.md-toast.is-success.is-accent-primary .md-toast-action {
  color: var(--md-on-primary-container);
}

.md-toast-action:focus-visible {
  background: color-mix(in oklab, currentColor 10%, transparent);
}

.md-toast.is-card .md-toast-action:focus-visible {
  background: color-mix(in oklab, currentColor 17%, transparent);
}

.md-toast-close {
  appearance: none;
  border: 0;
  background: transparent;
  color: inherit;
  opacity: 0.72;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition:
    opacity 160ms var(--md-ease-emphasized),
    background-color 160ms var(--md-ease-emphasized);
}

.md-toast-close:focus-visible {
  opacity: 1;
  background: color-mix(in oklab, currentColor 10%, transparent);
}

@media (hover: hover) and (pointer: fine) {
  .md-toast-action:hover {
    background: color-mix(in oklab, currentColor 10%, transparent);
  }

  .md-toast.is-card .md-toast-action:hover {
    background: color-mix(in oklab, currentColor 17%, transparent);
  }

  .md-toast-close:hover {
    opacity: 1;
    background: color-mix(in oklab, currentColor 10%, transparent);
  }
}

.md-toast-action:focus-visible,
.md-toast-close:focus-visible {
  outline: 2px solid color-mix(in oklab, currentColor 55%, transparent);
  outline-offset: 1px;
}

.md-toast-item-enter-active {
  /* 用 keyframes 在首帧立即起跑，避免 TransitionGroup 等下一帧才撤掉 opacity: 0 造成顶部空闪 */
  animation: md-toast-enter 300ms cubic-bezier(0.22, 1.12, 0.36, 1) both;
}

.md-toast-item-leave-active {
  position: absolute;
  z-index: 0;
  transition:
    opacity 180ms var(--md-ease-accelerate),
    transform 210ms var(--md-ease-accelerate);
}

.md-toast-item-leave-active.is-leaving-lower {
  transition:
    opacity 150ms ease-out,
    transform 180ms var(--md-ease-accelerate);
}

.md-toast-item-move {
  transition: transform 280ms var(--md-ease-emphasized);
}

.md-toast-item-leave-to {
  opacity: 0;
  transform: translate3d(0, -14px, 0) scale(0.94);
}

.md-toast-item-leave-to.is-leaving-lower {
  opacity: 0;
  transform: translate3d(0, 4px, 0) scale(0.94);
}

@keyframes md-toast-enter {
  0% {
    opacity: 0;
    transform: translate3d(0, -18px, 0) scale(0.92);
  }
  30% {
    opacity: 1;
  }
  100% {
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
  }
}

@keyframes md-toast-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .md-toast-viewport,
  .md-toast-action,
  .md-toast-close,
  .md-toast-item-leave-active,
  .md-toast-item-move {
    transition: none;
  }

  .md-toast-item-enter-active {
    animation: none;
  }

  .md-toast-spinner {
    animation-duration: 1800ms;
  }

  .md-toast-item-leave-to,
  .md-toast-item-leave-to.is-leaving-lower {
    transform: none;
  }
}
</style>
