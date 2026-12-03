<template>
  <div
    ref="hostRef"
    class="epub-shadow-host epub-scroll-host select-text"
    :data-chapter-index="chapterIndex"
  ></div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · EPUB Shadow DOM 纵向滚动章节组件
   ----------------------------------------------------------------------------
   将单章正文与清洗后的原书 CSS 挂载到 open ShadowRoot 内，与多栏分页共享
   三层样式表与缓存机制，实现纵向滚动模式下的原书排版还原。
   ========================================================================== */

import { onBeforeUnmount, onMounted, shallowRef, watch, type PropType } from 'vue';
import {
  applyEpubScrollShadowStyles,
  mountEpubScrollChapterDom
} from '../services/epubColumns.ts';
import type { EpubUserOverrideOptions } from '../services/epubCss.ts';
import type { Book } from '../types.ts';

const props = defineProps({
  book: { type: Object as PropType<Book>, required: true },
  chapterIndex: { type: Number, required: true },
  userOptions: { type: Object as PropType<EpubUserOverrideOptions>, required: true }
});

const emit = defineEmits<{ 'content-load': [] }>();

const hostRef = shallowRef<HTMLElement | null>(null);
let shadowRoot: ShadowRoot | null = null;
let mountedBookId = '';
let mountedChapterIndex = -1;
let mountedShadowHtml = '';

function onShadowLoad() {
  emit('content-load');
}

function syncView(forceStyleUpdate = false) {
  const host = hostRef.value;
  const book = props.book;
  if (!host || !book || !shadowRoot) return;

  const chapterIndex = Number(props.chapterIndex);
  const chapter = Number.isInteger(chapterIndex) ? book.chapters?.[chapterIndex] : undefined;
  if (!chapter) return;

  const shadowHtml = chapter.shadowHtml || chapter.htmlContent || '';
  const chapterChanged = mountedBookId !== book.id
    || mountedChapterIndex !== chapterIndex
    || mountedShadowHtml !== shadowHtml;

  if (chapterChanged) {
    mountEpubScrollChapterDom(shadowRoot, shadowHtml, chapterIndex);
    mountedBookId = book.id;
    mountedChapterIndex = chapterIndex;
    mountedShadowHtml = shadowHtml;
  }

  if (chapterChanged || forceStyleUpdate) {
    applyEpubScrollShadowStyles(shadowRoot, book, chapter, props.userOptions);
  }
}

onMounted(() => {
  const host = hostRef.value;
  if (!host) return;
  shadowRoot = host.shadowRoot || host.attachShadow({ mode: 'open' });
  shadowRoot.addEventListener('load', onShadowLoad, true);
  syncView(true);
});

onBeforeUnmount(() => {
  shadowRoot?.removeEventListener('load', onShadowLoad, true);
  shadowRoot = null;
});

watch([() => props.book, () => props.chapterIndex], () => syncView(false));
watch(() => props.userOptions, () => syncView(true));
</script>
