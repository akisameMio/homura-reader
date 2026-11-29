<template>
  <MobileBottomSheet :open="open" :title="sheetTitle" title-id="mobile-update-title" panel-id="mobile-update"
    :backdrop-dismissible="!isDownloading" :draggable="!isDownloading"
    :close-label="isDownloading ? '取消下载' : '关闭软件更新'"
    @close="onCancel" @cancel="onCancel" @opened="panelRef?.focusInitial(closeButton)" @closed="clearDisplay">
    <UpdateIslandPanel v-if="displayUpdate" ref="panelRef" v-bind="displayUpdate"
      @close="$emit('close')" @retry="$emit('retry')" @changelog="$emit('changelog')" @download="$emit('download')"
      @cancel-download="$emit('cancel-download')" @install="$emit('install')" />
    <template v-if="displayUpdate && displayUpdate.status !== 'idle'" #footer>
      <button v-if="primaryAction" type="button" :class="primaryAction.variant === 'tonal' ? 'md-tonal-button' : 'md-filled-button'"
        :disabled="primaryAction.disabled" @click="runPrimaryAction"><MdIcon :name="primaryAction.icon" />{{ primaryAction.label }}</button>
      <button v-if="!isDownloading" ref="closeButton" type="button" class="md-text-button" @click="onCancel">{{ displayUpdate.status === 'downloaded' ? t('稍后安装') : displayUpdate.status === 'available' ? t('稍后提醒') : t('关闭') }}</button>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import type { PropType } from 'vue';
import type { NormalizedRelease } from '../services/updates.ts';
import UpdateIslandPanel from './UpdateIslandPanel.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const props = defineProps({
  open: { type: Boolean, default: false },
  status: { type: String, default: 'idle' },
  release: { type: Object as PropType<NormalizedRelease | null>, default: null },
  currentVersion: { type: String, required: true },
  packageInfo: { type: Object, required: true },
  error: { type: Object, default: null },
  download: {
    type: Object,
    default: () => ({
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      fileName: '',
      path: '',
      size: 0,
      version: '',
      packageLabel: '',
      platform: ''
    })
  },
  downloadError: { type: Object, default: null }
});
const emit = defineEmits(['close', 'retry', 'changelog', 'download', 'cancel-download', 'install']);

const panelRef = shallowRef<InstanceType<typeof UpdateIslandPanel> | null>(null);
const closeButton = shallowRef<HTMLButtonElement | null>(null);
const primaryAction = computed(() => panelRef.value?.primaryAction);
const liveUpdate = computed(() => ({
  status: props.status,
  release: props.release,
  currentVersion: props.currentVersion,
  packageInfo: props.packageInfo,
  error: props.error,
  download: { ...props.download },
  downloadError: props.downloadError
}));
const displayUpdate = shallowRef<typeof liveUpdate.value | null>(null);
const isDownloading = computed(() => displayUpdate.value?.status === 'downloading');
const sheetTitle = computed(() => {
  if (isDownloading.value) return t('正在下载更新');
  if (displayUpdate.value?.status === 'downloaded') return t('下载完成');
  if (displayUpdate.value?.status === 'loading') return t('检查更新');
  return t('软件更新');
});

watch(() => props.open ? liveUpdate.value : null, update => {
  if (update) displayUpdate.value = update;
}, { immediate: true });

function clearDisplay() {
  if (!props.open) displayUpdate.value = null;
}

function runPrimaryAction() {
  if (props.open && primaryAction.value && !primaryAction.value.disabled) panelRef.value?.runPrimaryAction();
}

function onCancel() {
  if (!props.open) return;
  if (props.status === 'downloading') {
    emit('cancel-download');
    return;
  }
  emit('close');
}
</script>
