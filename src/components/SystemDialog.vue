<template>
  <dialog
    ref="dialogRef"
    class="system-dialog"
    :class="{ 'is-closing': closing }"
    :role="role === 'alertdialog' ? 'alertdialog' : undefined"
    :aria-labelledby="title ? titleId : undefined"
    :aria-busy="busy || undefined"
    @cancel.prevent="onCancelEvent"
    @click="onBackdropClick"
  >
    <div
      ref="surfaceRef"
      class="system-dialog-surface"
      :class="{ 'has-header': hasHeader, 'has-footer': hasFooter }"
      tabindex="-1"
      :style="surfaceStyle"
    >
      <header
        v-if="hasHeader"
        ref="headerRef"
        class="system-dialog-header"
        :class="{ 'has-back': !!backLabel, 'is-frosted': hasTopOverflow }"
      >
        <button
          v-if="backLabel"
          type="button"
          class="system-dialog-back"
          :aria-label="backLabel"
          :title="backLabel"
          :disabled="closeDisabled"
          @click="$emit('back')"
        >
          <MdIcon name="arrow_back" :size="20" />
        </button>

        <div v-if="icon" class="system-dialog-hero-badge-slot">
          <Transition name="system-dialog-badge" type="transition">
            <M3Shape
              :key="`${resolvedShape}-${icon}-${tone}`"
              class="system-dialog-hero-badge"
              :class="{ 'is-breathing': busy && icon === 'update' }"
              :name="resolvedShape"
              :size="56"
              :icon="icon"
              :icon-size="24"
              :tone="tone === 'danger' ? 'danger' : 'primary'"
            />
          </Transition>
        </div>

        <h2 v-if="title" :id="titleId" class="system-dialog-title">{{ title }}</h2>
        <p v-if="subtitle" class="system-dialog-subtitle">{{ subtitle }}</p>
        <div v-if="$slots.status" class="system-dialog-status">
          <slot name="status" />
        </div>
      </header>

      <div class="system-dialog-body-shell">
        <DesktopScrollbar
          :target="bodyRef"
          :inset-top="scrollbarInsetTop"
          :inset-bottom="scrollbarInsetBottom"
          :disabled="!open"
        />
        <div
          ref="bodyRef"
          class="system-dialog-body"
          @scroll.passive="scheduleOverflowSync"
        >
          <slot />
        </div>
      </div>

      <footer
        v-if="hasFooter"
        ref="footerRef"
        class="system-dialog-footer"
        :class="{ 'is-frosted': hasBottomOverflow }"
      >
        <div v-if="$slots['footer-start']" class="system-dialog-footer-start">
          <slot name="footer-start" />
        </div>

        <div class="system-dialog-footer-end">
          <button
            v-if="cancelLabel"
            ref="cancelButtonRef"
            type="button"
            class="system-dialog-text-btn"
            :disabled="closeDisabled"
            @click="requestCancel"
          >
            {{ cancelLabel }}
          </button>

          <slot name="footer-end">
            <button
              v-if="primaryAction"
              type="button"
              class="system-dialog-action"
              :class="{
                'is-primary': primaryAction.variant === 'primary' || !primaryAction.variant,
                'is-tonal': primaryAction.variant === 'tonal',
                'is-danger': primaryAction.variant === 'danger'
              }"
              :disabled="primaryAction.disabled"
              @click="$emit('primary')"
            >
              <MdIcon v-if="primaryAction.icon" :name="primaryAction.icon" :size="18" />
              <span>{{ primaryAction.label }}</span>
            </button>
          </slot>
        </div>
      </footer>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useSlots, watch, type PropType } from 'vue';
import { registerSheetDialog } from '../services/sheetDialogs.ts';
import type { M3ShapeName } from '../services/m3Shapes.ts';
import DesktopScrollbar from './DesktopScrollbar.vue';
import M3Shape from './M3Shape.vue';
import MdIcon from './MdIcon.vue';

export interface SystemDialogAction {
  label: string;
  icon?: string;
  variant?: 'primary' | 'tonal' | 'danger' | string;
  disabled?: boolean;
}

const props = defineProps({
  open: { type: Boolean, default: false },
  title: { type: String, default: '' },
  subtitle: { type: String, default: '' },
  icon: { type: String, default: '' },
  shape: { type: String as PropType<M3ShapeName | ''>, default: '' },
  tone: { type: String as PropType<'default' | 'danger'>, default: 'default' },
  role: { type: String as PropType<'dialog' | 'alertdialog'>, default: 'dialog' },
  width: { type: Number, default: 416 },
  backLabel: { type: String, default: '' },
  closeLabel: { type: String, default: '关闭' },
  closeDisabled: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  dismissOnBackdrop: { type: Boolean, default: true },
  cancelLabel: { type: String, default: '' },
  primaryAction: { type: Object as PropType<SystemDialogAction | null>, default: null }
});

const emit = defineEmits<{
  close: [];
  cancel: [];
  back: [];
  primary: [];
  closed: [];
}>();

const slots = useSlots();
const dialogRef = shallowRef<HTMLDialogElement | null>(null);
const surfaceRef = shallowRef<HTMLElement | null>(null);
const headerRef = shallowRef<HTMLElement | null>(null);
const bodyRef = shallowRef<HTMLElement | null>(null);
const footerRef = shallowRef<HTMLElement | null>(null);
const cancelButtonRef = shallowRef<HTMLButtonElement | null>(null);
const closing = ref(false);
const headerHeight = ref(0);
const footerHeight = ref(0);
const hasTopOverflow = ref(false);
const hasBottomOverflow = ref(false);
let closeTimer = 0;
let overflowSyncFrame = 0;
let unregisterDialog: (() => void) | null = null;
let chromeResizeObserver: ResizeObserver | null = null;
let bodyMutationObserver: MutationObserver | null = null;

const titleId = `system-dialog-title-${Math.random().toString(36).slice(2, 8)}`;
const resolvedShape = computed<M3ShapeName>(() => (
  props.shape || (props.tone === 'danger' ? 'soft-burst' : 'sunny')
));
const hasHeader = computed(() => (
  !!props.icon || !!props.title || !!props.subtitle || !!props.backLabel || !!slots.status
));
const hasFooter = computed(() => (
  !!props.cancelLabel || !!props.primaryAction || !!slots['footer-start'] || !!slots['footer-end']
));
const surfaceStyle = computed(() => ({
  '--system-dialog-width': `${props.width}px`,
  ...(hasHeader.value && headerHeight.value > 0
    ? { '--system-dialog-header-height': `${headerHeight.value}px` }
    : {}),
  ...(hasFooter.value && footerHeight.value > 0
    ? { '--system-dialog-footer-height': `${footerHeight.value}px` }
    : {})
}));
const scrollbarInsetTop = computed(() => (
  hasHeader.value ? Math.max(20, headerHeight.value + 4) : 12
));
const scrollbarInsetBottom = computed(() => (
  hasFooter.value ? Math.max(20, footerHeight.value + 4) : 12
));

function clearCloseTimer() {
  window.clearTimeout(closeTimer);
  closeTimer = 0;
}

function clearOverflowSyncFrame() {
  if (overflowSyncFrame) {
    window.cancelAnimationFrame(overflowSyncFrame);
    overflowSyncFrame = 0;
  }
}

function syncOverflowState() {
  const el = bodyRef.value;
  if (!el || !props.open) {
    hasTopOverflow.value = false;
    hasBottomOverflow.value = false;
    return;
  }
  hasTopOverflow.value = el.scrollTop > 1;
  hasBottomOverflow.value = el.scrollHeight - el.clientHeight - el.scrollTop > 1;
}

function scheduleOverflowSync() {
  if (overflowSyncFrame) return;
  overflowSyncFrame = window.requestAnimationFrame(() => {
    overflowSyncFrame = 0;
    syncOverflowState();
  });
}

function measureChromeHeight(el: HTMLElement | null) {
  if (!el) return 0;
  return Math.round(el.offsetHeight || el.getBoundingClientRect().height || 0);
}

function syncChromeHeights() {
  const nextHeader = hasHeader.value ? measureChromeHeight(headerRef.value) : 0;
  const nextFooter = hasFooter.value ? measureChromeHeight(footerRef.value) : 0;
  if (headerHeight.value !== nextHeader) headerHeight.value = nextHeader;
  if (footerHeight.value !== nextFooter) footerHeight.value = nextFooter;
  scheduleOverflowSync();
}

function disconnectChromeObserver() {
  clearOverflowSyncFrame();
  chromeResizeObserver?.disconnect();
  chromeResizeObserver = null;
  bodyMutationObserver?.disconnect();
  bodyMutationObserver = null;
}

function connectChromeObserver() {
  disconnectChromeObserver();
  syncChromeHeights();
  const header = headerRef.value;
  const footer = footerRef.value;
  const body = bodyRef.value;
  if (typeof ResizeObserver !== 'undefined' && (header || footer || body)) {
    chromeResizeObserver = new ResizeObserver(syncChromeHeights);
    if (header) chromeResizeObserver.observe(header);
    if (footer) chromeResizeObserver.observe(footer);
    if (body) chromeResizeObserver.observe(body);
  }
  if (typeof MutationObserver !== 'undefined' && body) {
    bodyMutationObserver = new MutationObserver(scheduleOverflowSync);
    bodyMutationObserver.observe(body, { childList: true, subtree: true, characterData: true });
  }
  scheduleOverflowSync();
}

function releaseRegistration() {
  unregisterDialog?.();
  unregisterDialog = null;
}

function openNativeDialog() {
  clearCloseTimer();
  closing.value = false;
  const el = dialogRef.value;
  if (!el) return;
  if (!el.open) {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    try {
      el.showModal();
    } catch {
      el.setAttribute('open', '');
    }
    releaseRegistration();
    unregisterDialog = registerSheetDialog(el, opener);
    const autoFocusTarget = el.querySelector<HTMLElement>('[autofocus]');
    if (!autoFocusTarget || document.activeElement !== autoFocusTarget) {
      surfaceRef.value?.focus({ preventScroll: true });
    }
  }
  connectChromeObserver();
}

function closeNativeDialog() {
  const el = dialogRef.value;
  if (!el || !el.open) {
    closing.value = false;
    releaseRegistration();
    return;
  }
  const finish = () => {
    if (props.open) return;
    closing.value = false;
    if (el.open) el.close();
    releaseRegistration();
    emit('closed');
  };
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    finish();
    return;
  }
  closing.value = true;
  clearCloseTimer();
  closeTimer = window.setTimeout(() => {
    closeTimer = 0;
    finish();
  }, 165);
}

watch(() => props.open, async () => {
  await nextTick();
  if (props.open) openNativeDialog();
  else {
    disconnectChromeObserver();
    closeNativeDialog();
  }
}, { immediate: true });

watch(
  [headerRef, footerRef, hasHeader, hasFooter, () => props.title, () => props.subtitle, () => props.icon],
  () => {
    if (!props.open) return;
    connectChromeObserver();
  },
  { flush: 'post' }
);

function requestClose() {
  if (props.closeDisabled) return;
  emit('close');
}

function requestCancel() {
  if (props.closeDisabled) return;
  emit('cancel');
}

function onCancelEvent() {
  requestClose();
}

function onBackdropClick(event: MouseEvent) {
  if (!props.dismissOnBackdrop || props.closeDisabled) return;
  if (event.target === dialogRef.value) requestClose();
}

onBeforeUnmount(() => {
  clearCloseTimer();
  disconnectChromeObserver();
  const el = dialogRef.value;
  if (el?.open) el.close();
  releaseRegistration();
});

defineExpose({ dialogRef, surfaceRef, cancelButtonRef });
</script>

<style scoped>
.system-dialog {
  margin: auto;
  padding: 0;
  border: 0;
  max-width: calc(100vw - 32px);
  max-height: calc(100dvh - 48px);
  overflow: visible;
  background: transparent;
  color: var(--md-on-surface);
  font-variant-numeric: tabular-nums;
}

.system-dialog::backdrop {
  background: color-mix(in oklab, var(--md-shadow-color) 32%, transparent);
  -webkit-backdrop-filter: blur(4px);
  backdrop-filter: blur(4px);
  animation: system-dialog-backdrop-in 200ms var(--md-ease-decelerate) both;
}

html[data-platform="android"] .system-dialog::backdrop {
  background: color-mix(in oklab, var(--md-shadow-color) 42%, transparent);
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}

.system-dialog.is-closing::backdrop {
  animation: system-dialog-backdrop-out 160ms var(--md-ease-accelerate) both;
}

.system-dialog-surface {
  --system-dialog-surface: color-mix(in oklab, var(--md-surface-container) 78%, var(--md-surface-low));
  --system-dialog-header-height: 132px;
  --system-dialog-footer-height: 80px;
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  width: min(var(--system-dialog-width, 416px), calc(100vw - 32px));
  max-height: calc(100dvh - 48px);
  overflow: hidden;
  border-radius: 28px;
  background: var(--system-dialog-surface);
  color: var(--md-on-surface);
  box-shadow:
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent),
    0 20px 48px -16px color-mix(in oklab, var(--md-shadow-color-soft) 44%, transparent);
  transform-origin: center center;
  animation: system-dialog-in 280ms var(--md-ease-expressive) both;
}

.system-dialog:focus,
.system-dialog-surface:focus,
.system-dialog-surface:focus-visible {
  outline: none;
}

.system-dialog.is-closing .system-dialog-surface {
  animation: system-dialog-out 160ms var(--md-ease-accelerate) both;
}

[data-mode="dark"] .system-dialog-surface {
  box-shadow:
    0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 58%, transparent),
    0 20px 46px -14px var(--md-shadow-color-soft);
}

/* Material 3 Expressive 悬浮磨砂头部：仅在上方有滚动溢出时激活，避免短弹窗出现边缘串色 */
.system-dialog-header {
  position: absolute;
  inset: 0 0 auto;
  z-index: 12;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 28px 24px 16px;
  pointer-events: none;
}

/* 毛玻璃层向内缩进（大于模糊半径），避免 WebKit 越过弹窗外框把外部深灰遮罩吸进左右/顶部边缘 */
.system-dialog-header::before {
  content: '';
  position: absolute;
  inset: 14px 16px -16px;
  z-index: -2;
  pointer-events: none;
  opacity: 0;
  transition: opacity 180ms var(--md-ease-decelerate);
}

.system-dialog-header.is-frosted::before {
  opacity: 1;
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
  -webkit-mask-image: linear-gradient(to bottom, #000 54%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 54%, transparent 100%);
}

/* 纯色渐变遮帘铺满整个顶栏宽度，无 backdrop-filter，零边缘串色 */
.system-dialog-header::after {
  content: '';
  position: absolute;
  inset: 0 0 -18px;
  z-index: -1;
  pointer-events: none;
  opacity: 0;
  background: linear-gradient(
    to bottom,
    var(--system-dialog-surface) 0%,
    var(--system-dialog-surface) 24%,
    color-mix(in oklab, var(--system-dialog-surface) 80%, transparent) 52%,
    color-mix(in oklab, var(--system-dialog-surface) 38%, transparent) 78%,
    transparent 100%
  );
  transition: opacity 180ms var(--md-ease-decelerate);
}

.system-dialog-header.is-frosted::after {
  opacity: 1;
}

:global(html[data-android-webview]) .system-dialog-header.is-frosted::before {
  display: none;
}

:global(html[data-android-webview]) .system-dialog-header::after {
  background: linear-gradient(
    to bottom,
    var(--system-dialog-surface) 0%,
    color-mix(in oklab, var(--system-dialog-surface) 88%, transparent) 68%,
    transparent 100%
  );
}

.system-dialog-header.has-back {
  padding-inline: 56px;
}

.system-dialog-back {
  position: absolute;
  top: 18px;
  left: 18px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--md-on-surface-variant);
  pointer-events: auto;
  cursor: pointer;
  transition:
    background-color 160ms var(--md-ease-decelerate),
    color 160ms var(--md-ease-decelerate),
    transform 200ms var(--md-ease-expressive);
}

.system-dialog-back:disabled {
  opacity: 0.38;
  cursor: default;
}

.system-dialog-back:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .system-dialog-back:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-on-surface) 8%, transparent);
    color: var(--md-on-surface);
  }
}

.system-dialog-back:not(:disabled):active {
  transform: scale(0.92);
}

.system-dialog-hero-badge-slot {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  margin-bottom: 14px;
}

.system-dialog-hero-badge {
  grid-area: 1 / 1;
}

.system-dialog-hero-badge.is-breathing {
  animation: system-dialog-badge-breathe 2.2s ease-in-out infinite;
}

.system-dialog-badge-enter-active {
  transition:
    opacity 180ms var(--md-ease-decelerate),
    transform 240ms var(--md-ease-expressive);
}

.system-dialog-badge-leave-active {
  animation: none !important;
  pointer-events: none;
  transition:
    opacity 120ms var(--md-ease-accelerate),
    transform 120ms var(--md-ease-accelerate);
}

.system-dialog-badge-enter-from {
  opacity: 0;
  transform: scale(0.82);
}

.system-dialog-badge-leave-to {
  opacity: 0;
  transform: scale(0.86);
}

.system-dialog-title {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.02em;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
}

.system-dialog-subtitle {
  margin: 6px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
}

.system-dialog-status {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 6px;
}

.system-dialog-body-shell {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
}

.system-dialog-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 24px 24px 24px;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.system-dialog-surface.has-header .system-dialog-body {
  padding-top: var(--system-dialog-header-height);
  scroll-padding-top: calc(var(--system-dialog-header-height) + 8px);
}

.system-dialog-surface.has-footer .system-dialog-body {
  padding-bottom: calc(var(--system-dialog-footer-height) + 4px);
  scroll-padding-bottom: calc(var(--system-dialog-footer-height) + 12px);
}

.system-dialog-body::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.system-dialog-body :deep(.md-mobile-sheet-card) {
  margin-bottom: 10px;
  border-radius: 20px;
}

.system-dialog-body :deep(.md-mobile-sheet-card:last-child) {
  margin-bottom: 0;
}

.system-dialog-body :deep(.md-mobile-sheet-label) {
  margin: 14px 12px 7px;
}

.system-dialog-body :deep(.md-mobile-sheet-label:first-child) {
  margin-top: 2px;
}

.system-dialog-body :deep(.md-mobile-sheet-row) {
  min-height: 58px;
  gap: 12px;
  padding: 10px 16px;
}

.system-dialog-body :deep(.md-mobile-sheet-row + .md-mobile-sheet-row::before) {
  inset-inline: 52px 16px;
}

.system-dialog-body :deep(.md-mobile-sheet-icon) {
  width: 24px;
  height: 24px;
  flex-basis: 24px;
  border-radius: 0;
  background: transparent;
}

.system-dialog-body :deep(.md-mobile-sheet-icon.is-accent) {
  background: transparent;
  color: var(--md-primary);
}

.system-dialog-body :deep(.md-mobile-sheet-icon.is-danger) {
  background: transparent;
  color: var(--md-error);
}

.system-dialog-body :deep(.md-mobile-sheet-field) {
  height: 46px;
  border-radius: 13px;
  font-size: 14px;
}

.system-dialog-body :deep(button.md-mobile-sheet-row:focus-visible) {
  outline: 2px solid var(--md-primary);
  outline-offset: -3px;
}

/* Material 3 Expressive 悬浮磨砂底栏：仅在下方有滚动溢出时激活，避免短弹窗出现边缘串色 */
.system-dialog-footer {
  position: absolute;
  inset: auto 0 0;
  z-index: 12;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 18px 24px 22px;
  pointer-events: none;
}

/* 毛玻璃层向内缩进（大于模糊半径），避免 WebKit 越过弹窗外框把外部深灰遮罩吸进左右/底部边缘 */
.system-dialog-footer::before {
  content: '';
  position: absolute;
  inset: -16px 16px 14px;
  z-index: -2;
  pointer-events: none;
  opacity: 0;
  transition: opacity 180ms var(--md-ease-decelerate);
}

.system-dialog-footer.is-frosted::before {
  opacity: 1;
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
  -webkit-mask-image: linear-gradient(to top, #000 56%, transparent 100%);
  mask-image: linear-gradient(to top, #000 56%, transparent 100%);
}

/* 纯色渐变遮帘铺满整个底栏宽度，无 backdrop-filter，零边缘串色 */
.system-dialog-footer::after {
  content: '';
  position: absolute;
  inset: -18px 0 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0;
  background: linear-gradient(
    to top,
    var(--system-dialog-surface) 0%,
    var(--system-dialog-surface) 24%,
    color-mix(in oklab, var(--system-dialog-surface) 80%, transparent) 52%,
    color-mix(in oklab, var(--system-dialog-surface) 38%, transparent) 78%,
    transparent 100%
  );
  transition: opacity 180ms var(--md-ease-decelerate);
}

.system-dialog-footer.is-frosted::after {
  opacity: 1;
}

:global(html[data-android-webview]) .system-dialog-footer.is-frosted::before {
  display: none;
}

:global(html[data-android-webview]) .system-dialog-footer::after {
  background: linear-gradient(
    to top,
    var(--system-dialog-surface) 0%,
    color-mix(in oklab, var(--system-dialog-surface) 88%, transparent) 68%,
    transparent 100%
  );
}

.system-dialog-footer-start {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  margin-inline-end: auto;
  pointer-events: auto;
}

.system-dialog-footer-end {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  pointer-events: auto;
}

.system-dialog-text-btn,
.system-dialog-footer-start :deep(.md-surface-text-button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 40px;
  min-height: 40px;
  padding: 0 16px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--md-primary);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  transition:
    border-radius 240ms var(--md-ease-expressive),
    transform 200ms var(--md-ease-expressive),
    background-color 160ms var(--md-ease-decelerate),
    opacity 160ms var(--md-ease-decelerate);
}

.system-dialog-text-btn:disabled {
  opacity: 0.38;
  cursor: default;
}

.system-dialog-text-btn:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .system-dialog-text-btn:not(:disabled):hover,
  .system-dialog-footer-start :deep(.md-surface-text-button:not(:disabled):hover) {
    background: color-mix(in oklab, var(--md-primary) 10%, transparent);
  }
}

.system-dialog-text-btn:not(:disabled):active,
.system-dialog-footer-start :deep(.md-surface-text-button:not(:disabled):active) {
  border-radius: 14px;
  transform: scale(0.96);
}

.system-dialog-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 76px;
  height: 40px;
  padding-inline: 22px;
  border: 0;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 650;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  transition:
    border-radius 240ms var(--md-ease-expressive),
    transform 200ms var(--md-ease-expressive),
    background-color 220ms var(--md-ease-decelerate),
    color 220ms var(--md-ease-decelerate),
    opacity 220ms var(--md-ease-decelerate);
}

.system-dialog-action.is-primary {
  background: var(--md-primary);
  color: var(--md-on-primary);
}

.system-dialog-action.is-tonal {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.system-dialog-action.is-danger {
  background: var(--md-error);
  color: var(--md-on-error);
}

.system-dialog-action:disabled {
  opacity: 0.38;
  cursor: default;
}

.system-dialog-action:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .system-dialog-action.is-primary:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-primary) 90%, var(--md-on-primary));
  }
  .system-dialog-action.is-tonal:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-primary-container) 90%, var(--md-on-primary-container));
  }
  .system-dialog-action.is-danger:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-error) 90%, var(--md-on-error));
  }
}

.system-dialog-action:not(:disabled):active {
  border-radius: 14px;
  transform: scale(0.96);
}

@keyframes system-dialog-in {
  from {
    opacity: 0;
    transform: translateY(10px) scale(0.94);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes system-dialog-out {
  from {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
  to {
    opacity: 0;
    transform: translateY(6px) scale(0.96);
  }
}

@keyframes system-dialog-backdrop-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes system-dialog-backdrop-out {
  from { opacity: 1; }
  to { opacity: 0; }
}

@keyframes system-dialog-badge-breathe {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.045); }
}

@media (prefers-reduced-motion: reduce) {
  .system-dialog::backdrop,
  .system-dialog.is-closing::backdrop,
  .system-dialog-surface,
  .system-dialog.is-closing .system-dialog-surface,
  .system-dialog-hero-badge.is-breathing,
  .system-dialog-badge-enter-active,
  .system-dialog-badge-leave-active,
  .system-dialog-back,
  .system-dialog-text-btn,
  .system-dialog-action {
    animation: none;
    transition: none;
  }
}
</style>
