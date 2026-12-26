<template>
  <MobileBottomSheet
    desktop-side
    tall
    :open="tts.audiobookSheetOpen"
    panel-id="tts-audiobook-sheet"
    title-id="tts-audiobook-title"
    :title="t('制作有声书')"
    :close-label="t('关闭有声书面板')"
    @close="tts.closeAudiobookMaker()"
    @cancel="tts.closeAudiobookMaker()"
  >
    <TtsAudiobookContent :controller="audiobook" />

    <template #footer>
      <TtsAudiobookFooterActions :controller="audiobook" />
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 制作有声书独立浮层（书籍详情页入口）
   ----------------------------------------------------------------------------
   与阅读器内听书抽屉子页共用 TtsAudiobookContent + TtsAudiobookFooterActions
   以及 useAudiobookMaker 控制器（单一源）。
   ========================================================================== */

import { computed } from 'vue';
import { useAudiobookMaker } from '../composables/useAudiobookMaker.ts';
import { useI18n } from '../composables/useI18n.ts';
import { useTtsStore } from '../stores/tts.ts';
import MobileBottomSheet from './MobileBottomSheet.vue';
import TtsAudiobookContent from './TtsAudiobookContent.vue';
import TtsAudiobookFooterActions from './TtsAudiobookFooterActions.vue';

const tts = useTtsStore();
const { t } = useI18n();

const audiobook = useAudiobookMaker(computed(() => tts.audiobookSheetOpen));
</script>
