<template>
  <section v-if="pending" ref="contentRef" class="duplicate-content" tabindex="-1">
    <p v-if="pending.batch" class="md-mobile-sheet-label">{{ t('检测到 {0} 本同名作品', { 0: pending.count }) }}</p>
    <div class="md-mobile-sheet-card">
      <div v-if="!pending.batch && pending.existingTitle" class="md-mobile-sheet-row">
        <span class="md-mobile-sheet-icon"><MdIcon name="local_library" /></span>
        <span class="md-mobile-sheet-copy"><b class="duplicate-title" :title="pending.existingTitle">{{ pending.existingTitle }}</b><small>{{ t('已在书架') }}</small></span>
      </div>
      <div v-for="item in incomingItems" :key="item.title" class="md-mobile-sheet-row">
        <span class="md-mobile-sheet-icon is-accent"><MdIcon name="upload_file" /></span>
        <span class="md-mobile-sheet-copy"><b class="duplicate-title" :title="item.title">{{ item.title }}</b><small>{{ pending.batch && (item.count ?? 0) > 1 ? t('待导入 {0} 个文件', { 0: item.count }) : t('待导入') }}</small></span>
      </div>
    </div>
    <div class="md-mobile-sheet-notice" :class="desktop ? 'is-island-note' : 'md-mobile-sheet-card'">
      <MdIcon name="info" /><span class="md-mobile-sheet-copy"><b>{{ t('仍然导入会保留为独立书本') }}</b></span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import type { PropType } from 'vue';
import type { DuplicatePending } from '../composables/useDuplicateImport.ts';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const props = defineProps({
  pending: { type: Object as PropType<DuplicatePending | null>, default: null },
  desktop: { type: Boolean, default: false }
});
const emit = defineEmits(['resolve']);
const contentRef = shallowRef<HTMLElement | null>(null);

const incomingItems = computed(() => {
  const pending = props.pending;
  if (!pending) return [];
  if (!pending.batch) return [{ title: pending.title || t('待导入文件'), count: 1 }];
  return (pending.items || []).slice(0, 2);
});
const primaryAction = computed(() => ({
  label: t('仍然导入'),
  icon: 'upload_file',
  variant: 'primary',
  disabled: !props.pending || !!props.pending.busy
}));

function runPrimaryAction() {
  if (!primaryAction.value.disabled) emit('resolve', true);
}

function focusInitial(skipButton?: HTMLButtonElement | null) {
  const target = skipButton && !skipButton.disabled ? skipButton : contentRef.value;
  target?.focus({ preventScroll: true });
  return !!target;
}

defineExpose({ primaryAction, runPrimaryAction, focusInitial });
</script>

<style scoped>
.duplicate-content { font-variant-numeric: tabular-nums; }
.duplicate-title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.is-island-note { padding: 0 14px; }
.is-island-note > .md3-icon { width: 18px; height: 18px; font-size: 18px; }
</style>
