<template>
  <dialog
    ref="dialogRef"
    class="system-dialog"
    :class="{ 'is-closing': closing }"
    :role="role === 'alertdialog' ? 'alertdialog' : undefined"
    :aria-labelledby="title ? titleId : undefined"
    @cancel.prevent="onCancelEvent"
    @click="onBackdropClick"
  >
    <div ref="surfaceRef" class="system-dialog-surface" tabindex="-1" :style="surfaceStyle">
      <ReaderDrawerHeader
        prominent
        :title="title"
        :subtitle="subtitle"
        :title-id="titleId"
        :back-label="backLabel"
        :close-label="closeLabel"
        :close-disabled="closeDisabled"
        @close="requestClose"
        @back="$emit('back')"
      />

      <div class="system-dialog-body">
        <slot />
      </div>

      <footer v-if="hasFooter" class="system-dialog-footer">
        <div class="system-dialog-footer-start">
          <slot name="footer-start">
            <button
              v-if="cancelLabel"
              ref="cancelButtonRef"
              type="button"
              class="md-surface-text-button system-dialog-text-btn"
              :disabled="closeDisabled"
              @click="requestCancel"
            >
              {{ cancelLabel }}
            </button>
          </slot>
        </div>

        <div class="system-dialog-footer-end">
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
              <MdIcon v-if="primaryAction.icon" :name="primaryAction.icon" :size="20" />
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
import MdIcon from './MdIcon.vue';
import ReaderDrawerHeader from './ReaderDrawerHeader.vue';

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
  role: { type: String as PropType<'dialog' | 'alertdialog'>, default: 'dialog' },
  width: { type: Number, default: 416 },
  backLabel: { type: String, default: '' },
  closeLabel: { type: String, default: '关闭' },
  closeDisabled: { type: Boolean, default: false },
  dismissOnBackdrop: { type: Boolean, default: true },
  cancelLabel: { type: String, default: '' },
  primaryAction: { type: Object as PropType<SystemDialogAction | null>, default: null }
});

const emit = defineEmits<{
  close: [];
  cancel: [];
  back: [];
  primary: [];
}>();

const slots = useSlots();
const dialogRef = shallowRef<HTMLDialogElement | null>(null);
const surfaceRef = shallowRef<HTMLElement | null>(null);
const cancelButtonRef = shallowRef<HTMLButtonElement | null>(null);
const closing = ref(false);
let closeTimer = 0;
let unregisterDialog: (() => void) | null = null;

const titleId = `system-dialog-title-${Math.random().toString(36).slice(2, 8)}`;
const surfaceStyle = computed(() => ({ '--system-dialog-width': `${props.width}px` }));
const hasFooter = computed(() => (
  !!props.cancelLabel || !!props.primaryAction || !!slots['footer-start'] || !!slots['footer-end']
));

function clearCloseTimer() {
  window.clearTimeout(closeTimer);
  closeTimer = 0;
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
}

function closeNativeDialog() {
  const el = dialogRef.value;
  if (!el || !el.open) {
    closing.value = false;
    releaseRegistration();
    return;
  }
  const finish = () => {
    closing.value = false;
    if (el.open && !props.open) el.close();
    releaseRegistration();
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

watch(() => props.open, async isOpen => {
  await nextTick();
  if (isOpen) openNativeDialog();
  else closeNativeDialog();
}, { immediate: true });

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
  display: flex;
  flex-direction: column;
  width: min(var(--system-dialog-width, 416px), calc(100vw - 32px));
  max-height: calc(100dvh - 48px);
  overflow: hidden;
  border-radius: 28px;
  background: color-mix(in oklab, var(--md-surface-container) 65%, var(--md-surface-low));
  color: var(--md-on-surface);
  box-shadow:
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 28%, transparent),
    0 18px 46px -16px color-mix(in oklab, var(--md-shadow-color-soft) 48%, transparent);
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
    0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 60%, transparent),
    0 18px 44px -12px var(--md-shadow-color-soft);
}

.system-dialog-surface :deep(.md-drawer-header.is-prominent) {
  min-height: 76px;
  padding: 16px 20px 12px;
}

.system-dialog-surface :deep(.md-drawer-title) {
  overflow-wrap: anywhere;
}

.system-dialog-body {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0 20px 4px;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.system-dialog-body::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.system-dialog-body :deep(.md-mobile-sheet-card) {
  margin-bottom: 10px;
  border-radius: 22px;
}

.system-dialog-body :deep(.md-mobile-sheet-card:last-child) {
  margin-bottom: 0;
}

.system-dialog-body :deep(.md-mobile-sheet-label) {
  margin: 14px 14px 7px;
}

.system-dialog-body :deep(.md-mobile-sheet-label:first-child) {
  margin-top: 3px;
}

.system-dialog-body :deep(.md-mobile-sheet-row) {
  min-height: 62px;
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

.system-dialog-footer {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 88px;
  padding: 16px 20px 20px;
}

.system-dialog-footer-start,
.system-dialog-footer-end {
  display: flex;
  align-items: center;
  gap: 8px;
}

.system-dialog-text-btn,
.system-dialog-footer-start :deep(.md-surface-text-button) {
  min-height: 44px;
  padding-inline: 12px;
  font-size: 13px;
  font-weight: 560;
}

.system-dialog-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-width: 104px;
  height: 56px;
  padding-inline: 22px;
  border: 0;
  border-radius: 28px;
  font-size: 13px;
  font-weight: 650;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  transition:
    border-radius 260ms var(--md-ease-expressive),
    transform 220ms var(--md-ease-expressive),
    background-color var(--md-duration-short) var(--md-ease-emphasized),
    opacity var(--md-duration-short) var(--md-ease-emphasized);
}

.system-dialog-action.is-primary {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.system-dialog-action.is-tonal {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.system-dialog-action.is-danger {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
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
    background: color-mix(in oklab, var(--md-primary-container) 92%, var(--md-on-primary-container));
  }
  .system-dialog-action.is-tonal:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-secondary-container) 92%, var(--md-on-secondary-container));
  }
  .system-dialog-action.is-danger:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-error-container) 92%, var(--md-on-error-container));
  }
}

.system-dialog-action:not(:disabled):active {
  border-radius: 16px;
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

@media (prefers-reduced-motion: reduce) {
  .system-dialog::backdrop,
  .system-dialog.is-closing::backdrop,
  .system-dialog-surface,
  .system-dialog.is-closing .system-dialog-surface,
  .system-dialog-action {
    animation: none;
    transition: none;
  }
}
</style>
