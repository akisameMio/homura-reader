<template>
  <MobileBottomSheet :open="open" :title="sheetTitle" title-id="mobile-import-progress-title"
    panel-id="mobile-import-progress" :busy="isRunning" scrim-closeable
    @close="closeSheet" @cancel="closeSheet" @opened="focusMinimize" @closed="finishClose">
    <ImportProgressPanel ref="panelRef" @retry="$emit('retry')" @close="closeSheet" />
    <template #footer>
      <button v-if="primaryAction" type="button" :class="primaryAction.variant === 'primary' ? 'md-filled-button' : 'md-tonal-button'"
        :disabled="primaryAction.disabled" @click="runPrimaryAction"><MdIcon :name="primaryAction.icon" />{{ primaryAction.label }}</button>
      <button v-if="isRunning || displayProgress?.canRetry" ref="secondaryButton" type="button"
        class="md-text-button" @click="closeSheet">{{ isRunning ? t('收起，继续导入') : t('关闭') }}</button>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import { useImportProgressStore } from '../stores/importProgress.ts';
import ImportProgressPanel from './ImportProgressPanel.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

defineEmits(['retry']);
const store = useImportProgressStore();
const panelRef = shallowRef<InstanceType<typeof ImportProgressPanel> | null>(null);
const secondaryButton = shallowRef<HTMLButtonElement | null>(null);
const open = computed(() => store.status !== 'idle' && store.expanded);
const primaryAction = computed(() => panelRef.value?.primaryAction);
const displayProgress = shallowRef<{ status: string; canRetry: boolean } | null>(null);
const isRunning = computed(() => displayProgress.value?.status === 'running');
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

watch(isRunning, running => {
  if (running && open.value) focusMinimize();
}, { flush: 'post' });

function focusMinimize() {
  if (isRunning.value) panelRef.value?.focusInitial(secondaryButton.value);
}

function runPrimaryAction() {
  if (open.value && primaryAction.value && !primaryAction.value.disabled) panelRef.value?.runPrimaryAction();
}

function closeSheet() {
  if (!open.value) return;
  const { status, startedAt, finishedAt } = store;
  dismissOnClosed = store.isRunning ? null : { status, startedAt, finishedAt };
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
