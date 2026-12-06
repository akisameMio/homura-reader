<template>
  <MobileBottomSheet :open="open" :title="sheetTitle" title-id="mobile-import-progress-title"
    panel-id="mobile-import-progress" :busy="isRunning" scrim-closeable
    @close="closeSheet" @cancel="closeSheet" @opened="focusMinimize" @closed="finishClose">
    <ImportProgressPanel ref="panelRef" @retry="$emit('retry')" @close="closeSheet" />
    <template #footer>
      <template v-if="isRunning">
        <button ref="minimizeButton" type="button" class="md-filled-button" @click="closeSheet">
          {{ t('收起，继续导入') }}
        </button>
        <button v-if="primaryAction" type="button" class="md-text-button import-stop-action"
          :disabled="primaryAction.disabled" @click="runPrimaryAction">
          <MdIcon :name="primaryAction.icon" :size="18" />{{ primaryAction.label }}
        </button>
      </template>
      <template v-else>
        <button v-if="primaryAction" ref="resultButton" type="button" :class="primaryAction.variant === 'primary' ? 'md-filled-button' : 'md-tonal-button'"
          :disabled="primaryAction.disabled" @click="runPrimaryAction"><MdIcon :name="primaryAction.icon" />{{ primaryAction.label }}</button>
        <button v-if="displayProgress?.canRetry" type="button"
          class="md-text-button" @click="closeSheet">{{ t('关闭') }}</button>
      </template>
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
const minimizeButton = shallowRef<HTMLButtonElement | null>(null);
const resultButton = shallowRef<HTMLButtonElement | null>(null);
const open = computed(() => store.status !== 'idle' && store.expanded);
const primaryAction = computed(() => panelRef.value?.primaryAction);
const displayProgress = shallowRef<{ status: string; canRetry: boolean } | null>(null);
const isRunning = computed(() => (
  (panelRef.value?.displayStatus ?? displayProgress.value?.status) === 'running'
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
  else if (wasFooterAction && !active?.isConnected) panelRef.value?.focusInitial(resultButton.value);
});

function focusMinimize() {
  if (isRunning.value) panelRef.value?.focusInitial(minimizeButton.value);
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
</style>
