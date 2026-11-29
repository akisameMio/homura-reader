<template>
  <div ref="menuRef">
    <p v-if="canPickFolder" class="md-mobile-sheet-label">{{ t('导入作品') }}</p>
    <div v-if="canPickFolder" class="md-mobile-sheet-card">
      <button type="button" class="md-mobile-sheet-row"
        :class="{ 'island-menu-item': desktop }" @click="$emit('pick-folder')">
        <span class="md-mobile-sheet-icon"><MdIcon name="folder_open" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('导入文件夹') }}</b><small>{{ t('图片目录会合并为一本漫画') }}</small></span>
        <MdIcon name="chevron_right" :size="desktop ? 20 : 24" />
      </button>
    </div>
    <p v-if="isAndroid && canPickFolder" class="md-mobile-sheet-hint px-3">{{ t('选择要导入的文件夹，里面的子文件夹也会一起扫描。按钮灰色时，可以进入下一级再选择。') }}</p>
    <div class="md-mobile-sheet-card">
      <button type="button" class="md-mobile-sheet-row" :class="{ 'island-menu-item': desktop }" @click="$emit('create-collection')">
        <span class="md-mobile-sheet-icon"><MdIcon name="create_new_folder" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('新建书库') }}</b></span>
        <MdIcon name="chevron_right" :size="desktop ? 20 : 24" />
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { canPickFolder, isAndroid } from '../services/platform.ts';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

defineProps({ desktop: { type: Boolean, default: false } });
const emit = defineEmits(['create-collection', 'pick-files', 'pick-folder']);
const menuRef = shallowRef<HTMLElement | null>(null);
const primaryAction = computed(() => ({
  label: t('选择文件'),
  icon: 'upload_file',
  variant: 'primary',
  disabled: false
}));

function runPrimaryAction() {
  emit('pick-files');
}

function focusInitial() {
  const target = menuRef.value?.querySelector<HTMLElement>('button:not(:disabled)');
  target?.focus({ preventScroll: true });
  return !!target;
}

defineExpose({ primaryAction, runPrimaryAction, focusInitial });
</script>
