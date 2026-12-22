<template>
  <MobileBottomSheet
    reader
    tall
    :open="ui.ttsOpen"
    panel-id="reader-tts-drawer"
    title-id="reader-tts-title"
    :title="t('听书')"
    :close-label="t('关闭听书面板')"
    body-class="reader-tts-drawer-body"
    @close="ui.closeTts()"
    @cancel="ui.closeTts()"
    @opened="onOpened"
  >
    <TtsSettingsContent ref="contentRef" />
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { shallowRef } from 'vue';
import { useUiStore } from '../stores/ui.ts';
import { useI18n } from '../composables/useI18n.ts';
import MobileBottomSheet from './MobileBottomSheet.vue';
import TtsSettingsContent from './TtsSettingsContent.vue';

const ui = useUiStore();
const { t } = useI18n();
const contentRef = shallowRef<InstanceType<typeof TtsSettingsContent> | null>(null);

function onOpened() {
  contentRef.value?.focusInitial();
}
</script>

<style scoped>
:global(#reader-tts-drawer.md-mobile-sheet) {
  border-radius: 24px 24px 0 0;
}

:global(.md-mobile-sheet-body.reader-tts-drawer-body) {
  padding: 12px 16px max(24px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
}

@media (max-width: 899px) {
  :global(.md-mobile-sheet-body.reader-tts-drawer-body) {
    padding: 8px 14px max(24px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
}
</style>
