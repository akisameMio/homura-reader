<template>
  <MobileBottomSheet :open="open" panel-id="mobile-shelf-dialog"
    :title="displayRequest?.title || t('添加内容')" title-id="mobile-shelf-dialog-title"
    animate-title
    :keyboard-anchored="displayRequest?.kind === 'name'"
    :resize-page="addContentPage"
    :page-direction="pageDirection"
    :back-label="displayRequest?.returnToImportMenu ? '返回添加内容' : ''"
    :backdrop-dismissible="displayRequest?.kind !== 'name'"
    @back="onCancel" @close="close" @cancel="onCancel" @panel-keydown="onPanelKeydown"
    @opened="focusRequest" @page-entered="onPageEntered" @closed="clearDisplay">
    <ShelfDialogContent v-if="displayRequest" ref="contentRef" :request="displayRequest" @resolve="resolve" />
    <ImportMenuContent v-else ref="menuRef"
      @pick-files="emit('pick-files')"
      @pick-folder="emit('pick-folder')" @create-collection="emit('create-collection')" />
    <template #footer>
      <template v-if="displayRequest">
        <button v-if="displayRequest.kind !== 'move' && primaryAction" type="button"
          :class="[primaryAction.variant === 'tonal' ? 'md-tonal-button' : 'md-filled-button', { 'md-mobile-sheet-danger': primaryAction.variant === 'danger' }]"
          :disabled="primaryAction.disabled" @click="runPrimaryAction"><MdIcon :name="primaryAction.icon" />{{ primaryAction.label }}</button>
        <button v-if="displayRequest.kind === 'folder' && displayRequest.folders?.length !== 0" type="button" class="md-tonal-button" @click="resolve(false)">{{ t('直接导入') }}</button>
        <button ref="cancelButton" type="button" class="md-text-button" @click="onCancel">{{ t('取消') }}</button>
      </template>
      <button v-else-if="menuAction" type="button" class="md-filled-button" :disabled="menuAction.disabled" @click="pickFiles">
        <MdIcon :name="menuAction.icon" />{{ menuAction.label }}
      </button>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useShelfDialogs } from '../composables/useShelfDialogs.ts';
import type { ShelfDialogOptions } from '../composables/useShelfDialogs.ts';
import ShelfDialogContent from './ShelfDialogContent.vue';
import ImportMenuContent from './ImportMenuContent.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();
const menuOpen = defineModel('menuOpen', { type: Boolean, required: true });
const emit = defineEmits(['back-to-import-menu', 'pick-files', 'pick-folder', 'create-collection']);

const { pendingShelfDialog, resolveShelfDialog } = useShelfDialogs();
const open = computed(() => !!pendingShelfDialog.value || menuOpen.value);
const displayRequest = shallowRef<ShelfDialogOptions | null>(null);
const contentRef = shallowRef<InstanceType<typeof ShelfDialogContent> | null>(null);
const menuRef = shallowRef<InstanceType<typeof ImportMenuContent> | null>(null);
const cancelButton = shallowRef<HTMLButtonElement | null>(null);
const primaryAction = computed(() => contentRef.value?.primaryAction);
const menuAction = computed(() => menuRef.value?.primaryAction);
const pageDirection = ref<'forward' | 'backward'>('forward');
const addContentPage = computed(() => {
  const request = displayRequest.value;
  if (!request) return 'menu';
  if (request.returnToImportMenu) return request.kind;
  return undefined;
});

watch(addContentPage, (next, previous) => {
  if (!next || !previous || next === previous) return;
  pageDirection.value = next === 'menu' ? 'backward' : 'forward';
}, { flush: 'sync' });

watch([pendingShelfDialog, menuOpen], ([request, open]) => {
  if (request || open) displayRequest.value = request;
}, { immediate: true });

watch(displayRequest, (request, previous) => {
  if (!open.value) return;
  if (request && (previous || request.returnToImportMenu)) focusRequest();
  else if (!request && previous?.returnToImportMenu) menuRef.value?.focusInitial();
}, { flush: 'post' });

function focusRequest() {
  if (!displayRequest.value || displayRequest.value !== pendingShelfDialog.value) return;
  void contentRef.value?.focusInitial(displayRequest.value.kind === 'name' ? null : cancelButton.value);
}

function onPageEntered() {
  if (!open.value) return;
  if (displayRequest.value) focusRequest();
  else menuRef.value?.focusInitial();
}

function clearDisplay() {
  if (!open.value) displayRequest.value = null;
}

function resolve(result?: string | boolean | null) {
  if (pendingShelfDialog.value && pendingShelfDialog.value === displayRequest.value) resolveShelfDialog(result);
}

function runPrimaryAction() {
  if (pendingShelfDialog.value === displayRequest.value && !primaryAction.value?.disabled) {
    contentRef.value?.runPrimaryAction();
  }
}

function pickFiles() {
  if (menuOpen.value && !pendingShelfDialog.value && !menuAction.value?.disabled) menuRef.value?.runPrimaryAction();
}

function close() {
  if (pendingShelfDialog.value) resolve();
  else menuOpen.value = false;
}

function onCancel() {
  if (pendingShelfDialog.value?.returnToImportMenu && pendingShelfDialog.value === displayRequest.value) emit('back-to-import-menu');
  else close();
}

function onPanelKeydown(event: KeyboardEvent) {
  if (displayRequest.value?.kind === 'name' && event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) {
    event.preventDefault();
  }
}
</script>
