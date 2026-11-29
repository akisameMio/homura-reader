<template>
  <MobileBottomSheet :open="!!pendingDuplicate" :title="t('发现同名书本')" title-id="mobile-duplicate-import-title"
    panel-id="mobile-duplicate-import" :busy="!!displayPending?.busy"
    @close="resolve()" @cancel="resolve()" @opened="focusSkip" @closed="clearDisplay">
    <DuplicateImportContent ref="contentRef" :pending="displayPending" @resolve="resolve" />
    <template #footer>
      <button v-if="primaryAction" type="button" class="md-filled-button" :disabled="primaryAction.disabled"
        @click="runPrimaryAction"><MdIcon :name="primaryAction.icon" />{{ primaryAction.label }}</button>
      <div class="md-mobile-sheet-actions">
        <button ref="skipButtonRef" type="button" class="md-tonal-button" :disabled="displayPending?.busy" @click="resolve()">{{ displayPending?.batch ? t('跳过这批') : t('跳过此书') }}</button>
        <button type="button" class="md-text-button" :disabled="displayPending?.busy" @click="resolve(DUPLICATE_SKIP_ALL)">{{ t('全部跳过') }}</button>
      </div>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import { useDuplicateImport, DUPLICATE_SKIP_ALL } from '../composables/useDuplicateImport.ts';
import type { DuplicatePending } from '../composables/useDuplicateImport.ts';
import DuplicateImportContent from './DuplicateImportContent.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const { pendingDuplicate, resolveImport } = useDuplicateImport();
const displayPending = shallowRef<DuplicatePending | null>(null);
const contentRef = shallowRef<InstanceType<typeof DuplicateImportContent> | null>(null);
const skipButtonRef = shallowRef<HTMLButtonElement | null>(null);
const primaryAction = computed(() => contentRef.value?.primaryAction);
watch(pendingDuplicate, pending => {
  if (pending) displayPending.value = pending;
}, { immediate: true });
watch(displayPending, (pending, previous) => {
  if (pending && previous) focusSkip();
}, { flush: 'post' });

function focusSkip() {
  if (displayPending.value && displayPending.value === pendingDuplicate.value) {
    contentRef.value?.focusInitial(skipButtonRef.value);
  }
}

function clearDisplay() {
  if (!pendingDuplicate.value) displayPending.value = null;
}

function resolve(result?: boolean | string) {
  const pending = pendingDuplicate.value;
  if (pending && pending === displayPending.value && !pending.busy) resolveImport(result);
}

function runPrimaryAction() {
  if (primaryAction.value && !primaryAction.value.disabled) contentRef.value?.runPrimaryAction();
}
</script>
