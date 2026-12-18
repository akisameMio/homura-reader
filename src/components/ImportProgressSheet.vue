<template>
  <MobileBottomSheet :open="open" :title="sheetTitle" title-id="mobile-import-progress-title"
    panel-id="mobile-import-progress" :aria-busy="isRunning || undefined"
    :resize-page="isRunning ? 'running' : 'result'" preserve-body-on-resize animate-title
    @close="closeSheet" @cancel="closeSheet" @opened="focusMinimize" @closed="finishClose">
    <ImportProgressPanel ref="panelRef" @retry="$emit('retry')" @close="closeSheet" />
    <template #footer>
      <button
        v-if="isRunning || primaryAction"
        ref="primaryFooterButton"
        type="button"
        :class="footerPrimaryClass"
        :disabled="!isRunning && !!primaryAction?.disabled"
        @click="onPrimaryFooterClick"
      >
        <Transition name="import-action-swap" mode="out-in">
          <span :key="footerPrimaryKey" class="import-footer-btn-content">
            <template v-if="isRunning">{{ t('收起，继续导入') }}</template>
            <template v-else-if="primaryAction">
              <MdIcon :name="primaryAction.icon" />{{ primaryAction.label }}
            </template>
          </span>
        </Transition>
      </button>
      <Transition name="import-secondary-action">
        <button
          v-if="isRunning && primaryAction"
          key="stop"
          type="button"
          class="md-text-button import-stop-action"
          :disabled="primaryAction.disabled"
          @click="runPrimaryAction"
        >
          <MdIcon :name="primaryAction.icon" :size="18" />{{ primaryAction.label }}
        </button>
        <button
          v-else-if="!isRunning && displayProgress?.canRetry"
          key="close"
          type="button"
          class="md-text-button"
          @click="closeSheet"
        >
          {{ t('关闭') }}
        </button>
      </Transition>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, shallowRef, watch } from 'vue';
import { useImportProgressStore } from '../stores/importProgress.ts';
import ImportProgressPanel from './ImportProgressPanel.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

defineEmits(['retry']);
const store = useImportProgressStore();
const panelRef = shallowRef<InstanceType<typeof ImportProgressPanel> | null>(null);
const primaryFooterButton = shallowRef<HTMLButtonElement | null>(null);
const open = computed(() => store.status !== 'idle' && store.expanded);
const primaryAction = computed(() => panelRef.value?.primaryAction);
const displayProgress = shallowRef<{ status: string; canRetry: boolean } | null>(null);
const isRunning = computed(() => (
  (panelRef.value?.displayStatus ?? displayProgress.value?.status) === 'running'
));
const footerPrimaryClass = computed(() => (
  isRunning.value || primaryAction.value?.variant === 'primary'
    ? 'md-filled-button'
    : 'md-tonal-button'
));
const footerPrimaryKey = computed(() => (
  isRunning.value ? 'minimize' : `result-${primaryAction.value?.icon ?? ''}-${primaryAction.value?.label ?? ''}`
));
const sheetTitle = computed(() => {
  if (isRunning.value) return t('导入进度');
  if (displayProgress.value?.status === 'cancelled') return t('导入已停止');
  return t('导入结果');
});
let dismissOnClosed: { status: string; startedAt: number; finishedAt: number } | null = null;

watch([open, () => store.status, () => store.canRetry], ([isOpen, status, canRetry]) => {
  if (!isOpen) return;
  displayProgress.value = { status, canRetry };
  dismissOnClosed = null;
}, { immediate: true });

watch(isRunning, async running => {
  const active = document.activeElement;
  const wasFooterAction = active?.closest('#mobile-import-progress .md-mobile-sheet-footer');
  await nextTick();
  if (!open.value || running !== isRunning.value) return;
  if (running) focusMinimize();
  else if (wasFooterAction && !active?.isConnected) panelRef.value?.focusInitial(primaryFooterButton.value);
});

function focusMinimize() {
  if (isRunning.value) panelRef.value?.focusInitial(primaryFooterButton.value);
}

function onPrimaryFooterClick() {
  if (isRunning.value) {
    closeSheet();
    return;
  }
  runPrimaryAction();
}

function runPrimaryAction() {
  if (open.value && primaryAction.value && !primaryAction.value.disabled) panelRef.value?.runPrimaryAction();
}

function closeSheet() {
  if (!open.value) return;
  const { status, startedAt, finishedAt } = store;
  dismissOnClosed = isRunning.value ? null : { status, startedAt, finishedAt };
  store.toggleExpanded(false);
}

function finishClose() {
  if (open.value) return;
  const result = dismissOnClosed;
  dismissOnClosed = null;
  displayProgress.value = null;
  if (result && store.status === result.status
    && store.startedAt === result.startedAt && store.finishedAt === result.finishedAt) store.dismiss();
}
</script>

<style scoped>
.import-stop-action {
  color: var(--md-error);
}

.import-footer-btn-content {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.import-action-swap-enter-active {
  transition:
    opacity 160ms var(--md-ease-emphasized),
    transform 160ms var(--md-ease-emphasized);
}

.import-action-swap-leave-active {
  transition:
    opacity 100ms var(--md-ease-emphasized),
    transform 100ms var(--md-ease-emphasized);
}

.import-action-swap-enter-from {
  opacity: 0;
  transform: translate3d(0, 4px, 0);
}

.import-action-swap-leave-to {
  opacity: 0;
  transform: translate3d(0, -3px, 0);
}

.import-secondary-action-enter-active {
  transition:
    opacity 180ms var(--md-ease-emphasized),
    transform 180ms var(--md-ease-emphasized);
}

/* 退场时立即脱离文档流，让弹窗高度补间在同一帧测到最终 1 按钮高度并同步收缩。 */
.import-secondary-action-leave-active {
  position: absolute;
  right: 14px;
  bottom: max(14px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  left: 14px;
  width: auto !important;
  pointer-events: none;
  transition:
    opacity 150ms var(--md-ease-emphasized),
    transform 150ms var(--md-ease-emphasized);
}

.import-secondary-action-enter-from {
  opacity: 0;
  transform: translate3d(0, 6px, 0);
}

.import-secondary-action-leave-to {
  opacity: 0;
  transform: translate3d(0, -4px, 0);
}

@media (prefers-reduced-motion: reduce) {
  .import-action-swap-enter-active,
  .import-action-swap-leave-active,
  .import-secondary-action-enter-active,
  .import-secondary-action-leave-active {
    transition: none;
  }

  .import-action-swap-enter-from,
  .import-action-swap-leave-to,
  .import-secondary-action-enter-from,
  .import-secondary-action-leave-to {
    transform: none;
  }
}
</style>
