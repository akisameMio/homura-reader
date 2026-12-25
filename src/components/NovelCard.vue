<template>
  <!-- 纸页：整块画布是纸，正文栏按舞台下发的宽度排版，页脚单独占 24px -->
  <article class="reader-page">
    <EpubColumnCard
      v-if="page.type === 'epub-column'"
      :page="page"
      :active-slot="activeSlot"
      @tts-highlight="emit('tts-highlight', $event)"
    />
    <div
      v-else
      ref="flowRef"
      class="reader-page-flow epub-content md-reader-prose"
      :data-chapter-index="page.chapterIndex"
      v-html="page.html"
    ></div>
    <footer class="reader-page-folio" aria-hidden="true">
      <span>{{ page.pageNumber }}</span>
    </footer>
  </article>
</template>

<script setup lang="ts">
import { onMounted, shallowRef, watch, type PropType } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useTtsStore } from '../stores/tts.ts';
import { applyTtsHighlight, clearTtsHighlights } from '../services/ttsHighlight.ts';
import EpubColumnCard from './EpubColumnCard.vue';
import type { ReaderPage } from '../types.ts';

const props = defineProps({
  page: { type: Object as PropType<ReaderPage>, required: true },
  activeSlot: { type: Boolean, default: true }
});
const emit = defineEmits<{
  'tts-highlight': [payload: { chapterIndex: number; columnIndex?: number; pageNumber?: number; found: boolean }];
}>();

const reader = useReaderStore();
const tts = useTtsStore();
const flowRef = shallowRef<HTMLElement | null>(null);
let lastHighlightKey = '';
let lastHighlightResult: { chapterIndex: number; pageNumber?: number; found: boolean } | null = null;

function syncProseHighlight(force = false) {
  if (props.page.type === 'epub-column') return;
  const el = flowRef.value;
  if (!el) return;
  const bookId = reader.currentBook?.id || '';
  const chapterIndex = Number(props.page.chapterIndex);
  const activeForChapter = tts.isActive
    && tts.bookId === bookId
    && chapterIndex === tts.chapterIndex
    && Boolean(tts.currentText);

  if (!activeForChapter) {
    if (lastHighlightKey) {
      clearTtsHighlights(el);
      lastHighlightKey = '';
      lastHighlightResult = null;
      if (props.activeSlot) emit('tts-highlight', { chapterIndex, pageNumber: props.page.pageNumber, found: false });
    }
    return;
  }

  const key = `${bookId}|${chapterIndex}|${props.page.pageNumber}|${tts.currentText}|${tts.settings.preferRubyText ? 1 : 0}`;
  if (!force && key === lastHighlightKey) {
    if (props.activeSlot && lastHighlightResult) {
      emit('tts-highlight', lastHighlightResult);
    }
    return;
  }
  const hit = applyTtsHighlight(el, tts.currentText, {
    preferRubyText: tts.settings.preferRubyText
  });
  lastHighlightKey = key;
  lastHighlightResult = { chapterIndex, pageNumber: props.page.pageNumber, found: Boolean(hit) };
  if (props.activeSlot) emit('tts-highlight', lastHighlightResult);
}

onMounted(() => syncProseHighlight(true));
watch(() => props.page, () => {
  lastHighlightKey = '';
  syncProseHighlight(true);
}, { flush: 'post' });
watch(
  () => [tts.isActive, tts.bookId, tts.chapterIndex, tts.currentText, tts.settings.preferRubyText, props.activeSlot],
  () => syncProseHighlight(false),
  { flush: 'post' }
);
</script>
