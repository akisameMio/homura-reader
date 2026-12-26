/* ============================================================================
   HOMURA · 有声书制作控制器（单一状态源）
   ----------------------------------------------------------------------------
   供阅读器内听书抽屉子页（ReaderTtsDrawer）与书籍详情独立浮层（TtsAudiobookSheet）
   共享章节多选、付费云端防误触确认、后台合成进度控制与批量/单章导出逻辑。
   ========================================================================== */

import { computed, ref, watch, type Ref } from 'vue';
import { useI18n } from './useI18n.ts';
import { isAndroid } from '../services/platform.ts';
import { canUseNativeBridge } from '../services/nativeRuntime.ts';
import { toast } from '../services/toast.ts';
import { getProviderCatalogItem } from '../services/ttsProviders.ts';
import { summarizeAudiobookSelection } from '../services/ttsAudiobookMaker.ts';
import { useTtsStore } from '../stores/tts.ts';

export function useAudiobookMaker(active: Ref<boolean>) {
  const tts = useTtsStore();
  const { t } = useI18n();

  const selectedIndices = ref<number[]>([]);
  const confirmingPaidCloud = ref(false);
  const exportingBatch = ref(false);

  const targetBook = computed(() => tts.audiobookTargetBook);
  const selectedSet = computed(() => new Set(selectedIndices.value));
  const canExportFiles = computed(() => !isAndroid || !canUseNativeBridge());
  const isSystemProvider = computed(() => !tts.activeProvider || tts.activeProvider.type === 'system');
  const isPaidCloudProvider = computed(() => {
    if (!tts.activeProvider) return false;
    return Boolean(getProviderCatalogItem(tts.activeProvider.type).requiresApiKey);
  });

  const completedChapterCount = computed(() => (
    tts.audiobookChapters.filter(ch => ch.completed || ch.playableFromCache).length
  ));

  const hasInitialChapter = computed(() => (
    tts.audiobookInitialChapter !== null
    && tts.audiobookChapters.some(ch => ch.chapterIndex === tts.audiobookInitialChapter)
  ));

  const activeJobForThisBook = computed(() => (
    tts.audiobookJob && targetBook.value && tts.audiobookJob.bookId === targetBook.value.id
      ? tts.audiobookJob
      : null
  ));

  const jobProgressPercent = computed(() => {
    const job = activeJobForThisBook.value;
    if (!job || job.totalChunks <= 0) return 0;
    return Math.round(Math.min(1, Math.max(0, job.completedChunks / job.totalChunks)) * 100);
  });

  const jobStatusLabel = computed(() => {
    const st = activeJobForThisBook.value?.status;
    if (st === 'paused') return t('已暂停');
    if (st === 'done') return t('已完成');
    if (st === 'error') return t('制作失败');
    return t('正在制作');
  });

  const selectionStats = computed(() => (
    summarizeAudiobookSelection(tts.audiobookChapters, selectedSet.value)
  ));

  const primaryDisabled = computed(() => {
    if (activeJobForThisBook.value?.status === 'running') return false;
    if (activeJobForThisBook.value?.status === 'paused') return false;
    return isSystemProvider.value || selectedIndices.value.length === 0 || selectionStats.value.pendingChunks <= 0;
  });

  const primaryButtonLabel = computed(() => {
    if (activeJobForThisBook.value?.status === 'running') return t('暂停制作');
    if (activeJobForThisBook.value?.status === 'paused') return t('继续制作');
    if (selectedIndices.value.length > 0 && selectionStats.value.pendingChunks === 0) return t('已完成');
    return t('开始制作');
  });

  const primaryLabelCandidates = computed(() => [
    t('开始制作'),
    t('暂停制作'),
    t('继续制作'),
    t('已完成')
  ]);

  watch(
    () => [active.value, tts.audiobookChapters, tts.audiobookInitialChapter] as const,
    ([open]) => {
      if (!open) {
        confirmingPaidCloud.value = false;
        return;
      }
      if (selectedIndices.value.length === 0 && tts.audiobookChapters.length > 0) {
        if (hasInitialChapter.value && tts.audiobookInitialChapter !== null) {
          selectedIndices.value = [tts.audiobookInitialChapter];
        } else {
          const firstIncomplete = tts.audiobookChapters.find(ch => !ch.completed);
          selectedIndices.value = firstIncomplete ? [firstIncomplete.chapterIndex] : [tts.audiobookChapters[0].chapterIndex];
        }
      }
    },
    { immediate: true }
  );

  watch(
    () => tts.audiobookTargetBook?.id,
    () => {
      selectedIndices.value = [];
      confirmingPaidCloud.value = false;
    }
  );

  function toggleChapter(idx: number) {
    confirmingPaidCloud.value = false;
    if (selectedSet.value.has(idx)) {
      selectedIndices.value = selectedIndices.value.filter(i => i !== idx);
    } else {
      selectedIndices.value = [...selectedIndices.value, idx].sort((a, b) => a - b);
    }
  }

  function selectCurrentChapter() {
    confirmingPaidCloud.value = false;
    if (tts.audiobookInitialChapter !== null) {
      selectedIndices.value = [tts.audiobookInitialChapter];
    }
  }

  function selectAllChapters() {
    confirmingPaidCloud.value = false;
    selectedIndices.value = tts.audiobookChapters.map(ch => ch.chapterIndex);
  }

  function clearSelection() {
    confirmingPaidCloud.value = false;
    selectedIndices.value = [];
  }

  function dismissPaidCloudConfirm() {
    confirmingPaidCloud.value = false;
  }

  function executeBuild() {
    confirmingPaidCloud.value = false;
    void tts.startAudiobookBuild([...selectedIndices.value]);
  }

  function onPrimaryAction() {
    if (activeJobForThisBook.value?.status === 'running') {
      tts.pauseAudiobookBuild();
      return;
    }
    if (activeJobForThisBook.value?.status === 'paused') {
      void tts.resumeAudiobookBuild();
      return;
    }
    if (isSystemProvider.value || selectionStats.value.pendingChunks <= 0) return;
    if (isPaidCloudProvider.value && !confirmingPaidCloud.value) {
      confirmingPaidCloud.value = true;
      return;
    }
    executeBuild();
  }

  function onPlayChapter(chapterIndex: number) {
    const book = targetBook.value;
    if (!book) return;
    void tts.playAudiobookChapter(book, chapterIndex);
  }

  async function onExportSingleChapter(chapterIndex: number) {
    const res = await tts.exportAudiobookChapter(chapterIndex);
    if (res) {
      toast.success(t('已导出 {0}', { 0: res.fileName }));
    }
  }

  async function onExportBatch() {
    exportingBatch.value = true;
    try {
      const completed = tts.audiobookChapters
        .filter(ch => ch.completed || ch.playableFromCache)
        .map(ch => ch.chapterIndex);
      const res = await tts.exportAudiobookChaptersBatch(completed);
      if (res && res.exportedCount > 0) {
        toast.success(t('已导出 {0} 个章节', { 0: res.exportedCount }));
      }
    } finally {
      exportingBatch.value = false;
    }
  }

  return {
    selectedIndices,
    confirmingPaidCloud,
    exportingBatch,
    targetBook,
    selectedSet,
    canExportFiles,
    isSystemProvider,
    isPaidCloudProvider,
    completedChapterCount,
    hasInitialChapter,
    activeJobForThisBook,
    jobProgressPercent,
    jobStatusLabel,
    selectionStats,
    primaryDisabled,
    primaryButtonLabel,
    primaryLabelCandidates,
    toggleChapter,
    selectCurrentChapter,
    selectAllChapters,
    clearSelection,
    dismissPaidCloudConfirm,
    executeBuild,
    onPrimaryAction,
    onPlayChapter,
    onExportSingleChapter,
    onExportBatch
  };
}

export type AudiobookMakerController = ReturnType<typeof useAudiobookMaker>;
