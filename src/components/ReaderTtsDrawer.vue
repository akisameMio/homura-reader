<template>
  <MobileBottomSheet
    ref="sheetRef"
    reader
    tall
    inline-tabs
    preserve-body-on-resize
    animate-title
    :open="ui.ttsOpen"
    :resize-page="page"
    panel-id="reader-tts-drawer"
    title-id="reader-tts-title"
    :title="sheetTitle"
    :close-label="t('关闭听书面板')"
    :back-label="sheetBackLabel"
    :footer-class="page === 'main' ? 'reader-tts-footer-hidden' : ''"
    @close="ui.closeTts()"
    @back="returnToMain"
    @cancel="handleCancel"
    @opened="onOpened"
  >
    <TtsSettingsContent
      ref="contentRef"
      :drawer-page="page"
      @open-providers="openProviders"
      @open-voices="openVoices"
      @provider-picked="returnToMain"
      @voice-picked="returnToMain"
    />

    <template #footer>
      <button
        v-if="page === 'providers' || page === 'voices'"
        type="button"
        class="md-tonal-button"
        @click="openMoreSettings"
      >
        <MdIcon name="tune" :size="18" />
        <span>{{ page === 'voices' ? t('管理角色音色') : t('管理语音提供商') }}</span>
      </button>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { useI18n } from '../composables/useI18n.ts';
import { useUiStore } from '../stores/ui.ts';
import MdIcon from './MdIcon.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import TtsSettingsContent from './TtsSettingsContent.vue';

type TtsDrawerPage = 'main' | 'providers' | 'voices';

const ui = useUiStore();
const { t } = useI18n();

const sheetRef = shallowRef<InstanceType<typeof MobileBottomSheet> | null>(null);
const contentRef = shallowRef<InstanceType<typeof TtsSettingsContent> | null>(null);
const page = ref<TtsDrawerPage>('main');

const sheetTitle = computed(() => {
  if (page.value === 'providers') return t('选择语音提供商');
  if (page.value === 'voices') return t('角色音色');
  return t('听书');
});

const sheetBackLabel = computed(() => (
  page.value !== 'main' ? t('返回听书') : ''
));

function scrollSheetTop() {
  void nextTick(() => {
    if (sheetRef.value?.body) sheetRef.value.body.scrollTop = 0;
  });
}

watch(() => ui.ttsOpen, open => {
  if (!open) return;
  page.value = ui.ttsDrawerPage || 'main';
  scrollSheetTop();
});

watch(() => ui.ttsDrawerPage, nextPage => {
  if (!ui.ttsOpen) return;
  page.value = nextPage || 'main';
  scrollSheetTop();
});

function openProviders() {
  page.value = 'providers';
  scrollSheetTop();
}

function openVoices() {
  page.value = 'voices';
  scrollSheetTop();
}

function returnToMain() {
  page.value = 'main';
  scrollSheetTop();
}

function handleCancel() {
  if (page.value !== 'main') {
    returnToMain();
    return;
  }
  ui.closeTts();
}

function openMoreSettings() {
  ui.requestSettingsSection('tts');
}

function onOpened() {
  if (page.value === 'main') {
    contentRef.value?.focusInitial();
  }
}
</script>

<style scoped>
:global(#reader-tts-drawer.md-mobile-sheet) {
  border-radius: 24px 24px 0 0;
}

:global(#reader-tts-drawer .mobile-sheet-drag-zone.is-prominent) {
  height: 18px;
}

:global(#reader-tts-drawer .has-inline-tabs) {
  min-height: 68px;
  gap: 10px;
  padding: 14px 16px;
}

:global(#reader-tts-drawer .has-inline-tabs .md-drawer-title) {
  font-size: 17px;
}

:global(#reader-tts-drawer .has-inline-tabs .md-icon-button) {
  position: relative;
  width: 36px;
  height: 36px;
}

:global(#reader-tts-drawer .has-inline-tabs .md-icon-button::after) {
  position: absolute;
  inset: -4px;
  content: '';
}

:global(#reader-tts-drawer .has-inline-tabs .md-icon-button .md3-icon) {
  width: 18px;
  height: 18px;
  font-size: 18px;
}

:global(#reader-tts-drawer .md-mobile-sheet-footer.reader-tts-footer-hidden) {
  display: none;
}

@media (max-width: 899px) {
  :global(#reader-tts-drawer .has-inline-tabs) {
    min-height: 52px;
    gap: 8px;
    padding: 4px 14px 10px;
  }

  :global(#reader-tts-drawer .has-inline-tabs .md-drawer-title) {
    font-size: 16px;
  }

  :global(#reader-tts-drawer .has-inline-tabs .md-icon-button) {
    width: 34px;
    height: 34px;
  }

  :global(#reader-tts-drawer .has-inline-tabs .md-icon-button .md3-icon) {
    width: 17px;
    height: 17px;
    font-size: 17px;
  }
}
</style>
