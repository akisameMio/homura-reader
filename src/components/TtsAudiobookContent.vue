<template>
  <div v-if="controller.targetBook.value" class="tts-ab-root">
    <!-- 顶部摘要卡 -->
    <section class="md-mobile-sheet-card tts-ab-summary">
      <div class="tts-ab-summary-head">
        <TtsProviderBadge v-if="tts.activeProvider" :type="tts.activeProvider.type" size="sm" />
        <div class="tts-ab-summary-copy">
          <b class="tts-ab-book-title">{{ controller.targetBook.value.title }}</b>
          <small class="tts-ab-provider-sub">{{ tts.activeProvider?.name || t('系统 TTS') }}</small>
        </div>
        <span class="tts-ab-count-pill tts-tabular">
          {{ controller.completedChapterCount.value }} / {{ tts.audiobookChapters.length }}
        </span>
      </div>
    </section>

    <!-- 系统 TTS 提示 -->
    <div
      v-if="controller.isSystemProvider.value"
      class="md-mobile-sheet-card md-mobile-sheet-notice"
      role="note"
    >
      <MdIcon name="info" :size="18" />
      <div class="md-mobile-sheet-copy">
        <b>{{ t('请先选择本地离线或云端语音提供商') }}</b>
      </div>
    </div>

    <!-- 运行态任务卡片 -->
    <section
      v-if="controller.activeJobForThisBook.value"
      class="md-mobile-sheet-card tts-ab-job-card"
      :aria-label="t('制作进度')"
    >
      <div class="tts-ab-job-head">
        <span class="tts-ab-job-title">{{ controller.jobStatusLabel.value }}</span>
        <span class="tts-ab-job-num tts-tabular">
          {{ controller.activeJobForThisBook.value.completedChunks }} / {{ controller.activeJobForThisBook.value.totalChunks }}
        </span>
      </div>
      <div class="tts-ab-progress-track">
        <span
          class="tts-ab-progress-fill"
          :style="{ width: `${controller.jobProgressPercent.value}%` }"
        ></span>
      </div>
      <div class="tts-ab-job-foot">
        <span class="tts-ab-job-chapter">{{ controller.activeJobForThisBook.value.currentChapterTitle }}</span>
        <div class="tts-ab-job-actions">
          <button
            v-if="controller.activeJobForThisBook.value.status === 'running' || controller.activeJobForThisBook.value.status === 'paused'"
            type="button"
            class="md-tonal-button tts-ab-mini-btn"
            @click="controller.activeJobForThisBook.value.status === 'running' ? tts.pauseAudiobookBuild() : tts.resumeAudiobookBuild()"
          >
            <MdStableLabel
              :label="controller.activeJobForThisBook.value.status === 'running' ? t('暂停') : t('继续')"
              :candidates="[t('暂停'), t('继续')]"
            />
          </button>
          <button
            type="button"
            class="md-text-button tts-ab-mini-btn"
            @click="tts.cancelAudiobookBuild()"
          >
            <span>{{ t('取消') }}</span>
          </button>
        </div>
      </div>
    </section>

    <!-- 付费云端防误触内联确认 -->
    <section
      v-if="controller.confirmingPaidCloud.value"
      class="md-mobile-sheet-card md-mobile-sheet-notice tts-ab-confirm"
      role="alertdialog"
      :aria-label="t('确认制作')"
    >
      <MdIcon name="warning" :size="18" />
      <div class="md-mobile-sheet-copy">
        <b>{{ t('确认使用云端语音制作') }}</b>
        <small class="tts-tabular">
          {{ t('待合成 {0} 块 · 约 {1} 字', { 0: controller.selectionStats.value.pendingChunks, 1: controller.selectionStats.value.pendingChars }) }}
        </small>
      </div>
      <div class="tts-ab-confirm-actions">
        <button
          type="button"
          class="md-text-button tts-ab-mini-btn"
          @click="controller.dismissPaidCloudConfirm()"
        >
          <span>{{ t('取消') }}</span>
        </button>
        <button
          type="button"
          class="md-tonal-button tts-ab-mini-btn"
          @click="controller.executeBuild()"
        >
          <span>{{ t('确认制作') }}</span>
        </button>
      </div>
    </section>

    <p v-if="tts.audiobookError" class="tts-ab-error" role="alert">
      {{ tts.audiobookError }}
    </p>

    <!-- 章节选择区 -->
    <div class="tts-ab-toolbar">
      <h3 class="md-mobile-sheet-label tts-ab-label">{{ t('选择章节') }}</h3>
      <div class="tts-ab-quick-btns">
        <button
          v-if="controller.hasInitialChapter.value"
          type="button"
          class="tts-ab-chip"
          @click="controller.selectCurrentChapter()"
        >
          <span>{{ t('当前章') }}</span>
        </button>
        <button
          type="button"
          class="tts-ab-chip"
          @click="controller.selectAllChapters()"
        >
          <span>{{ t('全选') }}</span>
        </button>
        <button
          type="button"
          class="tts-ab-chip"
          @click="controller.clearSelection()"
        >
          <span>{{ t('清空') }}</span>
        </button>
      </div>
    </div>

    <div v-if="tts.audiobookLoading" class="md-mobile-sheet-card tts-ab-empty" role="status">
      {{ t('加载中…') }}
    </div>
    <div v-else-if="tts.audiobookChapters.length === 0" class="md-mobile-sheet-card tts-ab-empty">
      {{ t('暂无可制作的正文章节') }}
    </div>
    <div v-else class="md-mobile-sheet-card tts-ab-chapter-list">
      <div
        v-for="chapter in tts.audiobookChapters"
        :key="chapter.chapterIndex"
        class="tts-ab-chapter-row"
        :class="{ 'is-done': chapter.completed || chapter.playableFromCache }"
      >
        <button
          type="button"
          class="tts-ab-chapter-hit"
          role="checkbox"
          :aria-checked="controller.selectedSet.value.has(chapter.chapterIndex)"
          @click="controller.toggleChapter(chapter.chapterIndex)"
        >
          <span
            class="tts-ab-check"
            :class="{ 'is-checked': controller.selectedSet.value.has(chapter.chapterIndex) }"
            aria-hidden="true"
          >
            <MdIcon v-if="controller.selectedSet.value.has(chapter.chapterIndex)" name="check" :size="14" />
          </span>
          <span class="tts-ab-chapter-copy">
            <span class="tts-ab-chapter-title">{{ chapter.title }}</span>
            <small class="tts-ab-chapter-meta tts-tabular">
              {{ chapter.cachedChunks }} / {{ chapter.totalChunks }}
              <template v-if="chapter.completed || chapter.playableFromCache"> · {{ t('已完成') }}</template>
            </small>
          </span>
        </button>

        <div v-if="chapter.completed || chapter.playableFromCache" class="tts-ab-row-actions">
          <MdIconButton
            type="button"
            class="tts-ab-export-btn"
            :aria-label="`${t('播放')} ${chapter.title}`"
            @click="controller.onPlayChapter(chapter.chapterIndex)"
          >
            <MdIcon name="play_arrow" :size="18" />
          </MdIconButton>
          <MdIconButton
            v-if="controller.canExportFiles.value"
            type="button"
            class="tts-ab-export-btn"
            :disabled="tts.audiobookExportingChapter === chapter.chapterIndex"
            :aria-label="`${t('导出')} ${chapter.title}`"
            @click="controller.onExportSingleChapter(chapter.chapterIndex)"
          >
            <MdIcon name="download" :size="18" />
          </MdIconButton>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { AudiobookMakerController } from '../composables/useAudiobookMaker.ts';
import { useI18n } from '../composables/useI18n.ts';
import { useTtsStore } from '../stores/tts.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdStableLabel from './MdStableLabel.vue';
import TtsProviderBadge from './TtsProviderBadge.vue';

defineProps<{
  controller: AudiobookMakerController;
}>();

const tts = useTtsStore();
const { t } = useI18n();
</script>

<style scoped>
.tts-ab-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.tts-ab-summary {
  padding: 14px 16px;
}

.tts-ab-summary-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.tts-ab-summary-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tts-ab-book-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--md-on-surface);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-ab-provider-sub {
  font-size: 12px;
  color: var(--md-on-surface-variant);
}

.tts-ab-count-pill {
  flex: none;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.tts-ab-job-card {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tts-ab-job-head,
.tts-ab-job-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.tts-ab-job-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--md-on-surface);
}

.tts-ab-job-num {
  font-size: 12px;
  color: var(--md-on-surface-variant);
}

.tts-ab-progress-track {
  height: 6px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  overflow: hidden;
}

.tts-ab-progress-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--md-primary);
  transition: width 220ms cubic-bezier(0.2, 0, 0, 1);
}

.tts-ab-job-chapter {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--md-on-surface-variant);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-ab-job-actions,
.tts-ab-confirm-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.tts-ab-mini-btn {
  min-height: 30px;
  padding: 0 12px;
  font-size: 12px;
}

.tts-ab-confirm {
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.tts-ab-error {
  margin: 0;
  font-size: 12px;
  color: var(--md-error);
}

.tts-ab-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.tts-ab-label {
  margin: 0;
}

.tts-ab-quick-btns {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tts-ab-chip {
  min-height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 60%, transparent);
  background: transparent;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
}

.tts-ab-chip:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.tts-ab-empty {
  padding: 20px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--md-on-surface-variant);
}

.tts-ab-chapter-list {
  display: flex;
  flex-direction: column;
  padding: 4px 0;
}

.tts-ab-chapter-row {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px 4px 12px;
  transition: background-color 150ms ease;
}

.tts-ab-chapter-row + .tts-ab-chapter-row {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

.tts-ab-chapter-hit {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--md-on-surface);
  text-align: left;
  cursor: pointer;
}

.tts-ab-chapter-hit:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

.tts-ab-check {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  border: 1.5px solid color-mix(in oklab, var(--md-outline) 78%, transparent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--md-on-primary);
  transition: background-color 150ms ease, border-color 150ms ease;
}

.tts-ab-check.is-checked {
  background: var(--md-primary);
  border-color: var(--md-primary);
}

.tts-ab-chapter-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tts-ab-chapter-title {
  font-size: 13.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-ab-chapter-meta {
  font-size: 12px;
  color: var(--md-on-surface-variant);
}

.tts-ab-row-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.tts-ab-export-btn {
  display: grid;
  width: 36px;
  height: 36px;
  flex: none;
  place-items: center;
  border-radius: 50%;
  color: var(--md-on-surface-variant);
}

.tts-ab-export-btn:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

@media (hover: hover) and (pointer: fine) {
  .tts-ab-export-btn:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-on-surface) 8%, transparent);
    color: var(--md-on-surface);
  }
}

.tts-tabular {
  font-variant-numeric: tabular-nums;
}

html[data-surface-material="frosted"] .tts-ab-chip {
  background: var(--md-glass-sheet-card);
  border-color: var(--md-glass-outline);
}

@media (hover: hover) and (pointer: fine) {
  .tts-ab-chip:hover {
    background: color-mix(in oklab, var(--md-on-surface) 7%, transparent);
    border-color: color-mix(in oklab, var(--md-outline) 65%, transparent);
    color: var(--md-on-surface);
  }

  html[data-surface-material="frosted"] .tts-ab-chip:hover {
    background: color-mix(in oklab, var(--md-on-surface) 10%, var(--md-glass-sheet-card));
    border-color: var(--md-glass-outline);
  }

  .tts-ab-chapter-row:hover {
    background: color-mix(in oklab, var(--md-on-surface) 5%, transparent);
  }
}

@media (prefers-reduced-motion: reduce) {
  .tts-ab-progress-fill,
  .tts-ab-chip,
  .tts-ab-chapter-row,
  .tts-ab-check {
    transition: none;
  }
}
</style>
