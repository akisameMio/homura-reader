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
    :page-direction="pageDirection"
    panel-id="reader-tts-drawer"
    title-id="reader-tts-title"
    :title="sheetTitle"
    :close-label="t('关闭听书面板')"
    :back-label="sheetBackLabel"
    :footer-class="page === 'main' ? 'is-fade-only' : ''"
    @close="ui.closeTts()"
    @back="returnToMain"
    @cancel="handleCancel"
    @opened="onOpened"
  >
    <template #status>
      <button
        v-if="page === 'main' && tts.isActive"
        type="button"
        class="tts-header-stop md-filled-button"
        :aria-label="t('停止听书')"
        @click="tts.stop()"
      >
        <MdIcon name="stop" :size="17" />
        <span>{{ t('停止听书') }}</span>
      </button>
    </template>
    <TtsAudiobookContent
      v-if="page === 'audiobook'"
      :controller="audiobook"
    />
    <TtsSettingsContent
      v-else
      ref="contentRef"
      :drawer-page="page"
      @open-providers="openProviders"
      @open-voices="openVoices"
      @open-audiobook="openAudiobook"
      @provider-picked="returnToMain"
      @voice-picked="returnToMain"
    />

    <template #footer>
      <TtsAudiobookFooterActions
        v-if="page === 'audiobook'"
        :controller="audiobook"
      />
      <div v-else-if="page === 'providers' || page === 'voices'" class="md-sheet-icon-actions">
        <MdTooltip :label="page === 'voices' ? t('管理角色音色') : t('管理语音提供商')" placement="top">
          <MdIconButton
            type="button"
            class="md-sheet-icon-action is-surface"
            :aria-label="page === 'voices' ? t('管理角色音色') : t('管理语音提供商')"
            @click="openMoreSettings"
          >
            <MdIcon name="tune" :size="19" />
          </MdIconButton>
        </MdTooltip>
      </div>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { useAudiobookMaker } from '../composables/useAudiobookMaker.ts';
import { useI18n } from '../composables/useI18n.ts';
import { useReaderStore } from '../stores/reader.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useUiStore } from '../stores/ui.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import MdTooltip from './MdTooltip.vue';
import TtsAudiobookContent from './TtsAudiobookContent.vue';
import TtsAudiobookFooterActions from './TtsAudiobookFooterActions.vue';
import TtsSettingsContent from './TtsSettingsContent.vue';

type TtsDrawerPage = 'main' | 'providers' | 'voices' | 'audiobook';

const reader = useReaderStore();
const tts = useTtsStore();
const ui = useUiStore();
const { t } = useI18n();

const sheetRef = shallowRef<InstanceType<typeof MobileBottomSheet> | null>(null);
const contentRef = shallowRef<InstanceType<typeof TtsSettingsContent> | null>(null);
const page = ref<TtsDrawerPage>('main');
const pageDirection = ref<'forward' | 'backward'>('forward');

const audiobook = useAudiobookMaker(computed(() => ui.ttsOpen && page.value === 'audiobook'));

const sheetTitle = computed(() => {
  if (page.value === 'providers') return t('选择语音提供商');
  if (page.value === 'voices') return t('角色音色');
  if (page.value === 'audiobook') return t('制作有声书');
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
  pageDirection.value = 'forward';
  page.value = ui.ttsDrawerPage || 'main';
  scrollSheetTop();
});

watch(() => ui.ttsDrawerPage, nextPage => {
  if (!ui.ttsOpen) return;
  const target = nextPage || 'main';
  pageDirection.value = target === 'main' ? 'backward' : 'forward';
  page.value = target;
});

function openProviders() {
  pageDirection.value = 'forward';
  page.value = 'providers';
}

function openVoices() {
  pageDirection.value = 'forward';
  page.value = 'voices';
}

function openAudiobook() {
  const current = reader.currentBook;
  const meta = current
    ? {
      id: current.id,
      title: current.title,
      type: current.type,
      format: current.format,
      author: current.author
    }
    : null;
  const initialChapter = current && tts.bookId === current.id ? tts.chapterIndex : null;
  pageDirection.value = 'forward';
  page.value = 'audiobook';
  void tts.openAudiobookMaker(meta, initialChapter, { openSheet: false });
}

function returnToMain() {
  pageDirection.value = 'backward';
  page.value = 'main';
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

:global(#reader-tts-drawer .tts-header-stop) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  gap: 5px;
  min-height: 36px;
  padding: 0 14px;
  border: 0;
  border-radius: 999px;
  background: var(--md-error);
  color: var(--md-on-error);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  box-shadow: 0 3px 12px -4px color-mix(in oklab, var(--md-shadow-color-soft) 45%, transparent);
  cursor: pointer;
  transition: background-color var(--md-duration-short) var(--md-ease-emphasized),
    box-shadow var(--md-duration-short) var(--md-ease-emphasized),
    transform var(--md-duration-short) var(--md-ease-emphasized);
}

:global(#reader-tts-drawer .tts-header-stop:focus-visible) {
  outline: 2px solid var(--md-error);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  :global(#reader-tts-drawer .tts-header-stop:hover:not(:disabled)) {
    background: color-mix(in oklab, var(--md-error) 90%, var(--md-on-error));
    box-shadow: 0 4px 14px -4px color-mix(in oklab, var(--md-error) 40%, transparent);
  }
}

:global(#reader-tts-drawer .tts-header-stop:active:not(:disabled)) {
  background: color-mix(in oklab, var(--md-error) 82%, var(--md-on-error));
  transform: scale(0.97);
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

  :global(#reader-tts-drawer .tts-header-stop) {
    min-height: 34px;
    padding-inline: 12px;
    font-size: 11.5px;
  }
}

@media (prefers-reduced-motion: reduce) {
  :global(#reader-tts-drawer .tts-header-stop) {
    transition: none;
  }
}
</style>
