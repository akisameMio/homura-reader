<template>
  <div class="md-sheet-icon-actions">
    <MdTooltip
      v-if="controller.completedChapterCount.value > 0 && controller.canExportFiles.value"
      :label="t('批量导出')"
      placement="top"
    >
      <MdIconButton
        type="button"
        class="md-sheet-icon-action is-surface"
        :disabled="controller.exportingBatch.value"
        :aria-label="t('批量导出')"
        @click="controller.onExportBatch()"
      >
        <MdIcon name="download" :size="19" />
      </MdIconButton>
    </MdTooltip>
    <button
      type="button"
      class="md-filled-button md-sheet-pill-primary"
      :disabled="controller.primaryDisabled.value"
      @click="controller.onPrimaryAction()"
    >
      <MdStableLabel
        :label="controller.primaryButtonLabel.value"
        :candidates="controller.primaryLabelCandidates.value"
      />
    </button>
  </div>
</template>

<script setup lang="ts">
import type { AudiobookMakerController } from '../composables/useAudiobookMaker.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdStableLabel from './MdStableLabel.vue';
import MdTooltip from './MdTooltip.vue';

defineProps<{
  controller: AudiobookMakerController;
}>();

const { t } = useI18n();
</script>
