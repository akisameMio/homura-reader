<template>
  <div
    ref="hostRef"
    class="reader-page-flow epub-shadow-host epub-column-host"
    :data-chapter-index="page.chapterIndex"
    :data-column-index="page.columnIndex ?? 0"
  ></div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · EPUB Shadow DOM 多栏纸页组件
   ----------------------------------------------------------------------------
   将单章正文与清洗后的原书 CSS 挂载到 open ShadowRoot 内，通过 CSS Multi-column
   与 translate3d 显示当前栏。同章内翻页只更新 transform，零 DOM 重建。
   ========================================================================== */

import { onBeforeUnmount, onMounted, shallowRef, watch, type PropType } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useThemeStore } from '../stores/theme.ts';
import { useTtsStore } from '../stores/tts.ts';
import {
  applyEpubShadowStyles,
  epubColumnTransform,
  mountEpubChapterDom,
  resolveEpubColumnGeometry,
  resolveEpubUserOptions,
  type EpubColumnGeometry
} from '../services/epubColumns.ts';
import {
  applyTtsHighlight,
  clearTtsHighlights,
  resolveEpubColumnIndexForElement
} from '../services/ttsHighlight.ts';
import type { ReaderPage } from '../types.ts';

const props = defineProps({
  page: { type: Object as PropType<ReaderPage>, required: true },
  activeSlot: { type: Boolean, default: true }
});
const emit = defineEmits<{
  'tts-highlight': [payload: { chapterIndex: number; columnIndex?: number; found: boolean }];
}>();

const reader = useReaderStore();
const theme = useThemeStore();
const tts = useTtsStore();
const hostRef = shallowRef<HTMLElement | null>(null);

let shadowRoot: ShadowRoot | null = null;
let columnsEl: HTMLDivElement | null = null;
let mountedBookId = '';
let mountedChapterIndex = -1;
let mountedShadowHtml = '';
let resizeObserver: ResizeObserver | null = null;
let cachedGeometry: EpubColumnGeometry | null = null;
let lastAppliedHighlightKey = '';
let lastHighlightResult: { chapterIndex: number; columnIndex?: number; found: boolean } | null = null;

function syncTtsHighlight(force = false) {
  if (!shadowRoot) return;
  const bookId = reader.currentBook?.id || '';
  const chapterIndex = Number(props.page.chapterIndex);
  const activeForChapter = tts.isActive
    && tts.bookId === bookId
    && chapterIndex === tts.chapterIndex
    && Boolean(tts.currentText);

  if (!activeForChapter) {
    if (lastAppliedHighlightKey) {
      clearTtsHighlights(shadowRoot);
      lastAppliedHighlightKey = '';
      lastHighlightResult = null;
      if (props.activeSlot) emit('tts-highlight', { chapterIndex, found: false });
    }
    return;
  }

  const key = `${bookId}|${chapterIndex}|${tts.currentText}|${tts.settings.preferRubyText ? 1 : 0}`;
  if (!force && key === lastAppliedHighlightKey) {
    if (props.activeSlot && lastHighlightResult) {
      emit('tts-highlight', lastHighlightResult);
    }
    return;
  }

  const hit = applyTtsHighlight(shadowRoot, tts.currentText, {
    preferRubyText: tts.settings.preferRubyText
  });
  lastAppliedHighlightKey = key;

  let columnIndex: number | undefined;
  if (hit && columnsEl && cachedGeometry) {
    const hitEl = hit instanceof Element ? hit : hit.startContainer.parentElement;
    if (hitEl) {
      columnIndex = resolveEpubColumnIndexForElement(
        hitEl,
        columnsEl,
        cachedGeometry.stride,
        cachedGeometry.vertical
      );
    }
  }
  lastHighlightResult = { chapterIndex, columnIndex, found: Boolean(hit) };
  if (props.activeSlot) {
    emit('tts-highlight', lastHighlightResult);
  }
}

function readCurrentGeometry(host: HTMLElement): EpubColumnGeometry {
  const stage = host.closest<HTMLElement>('[data-reader-stage]');
  const stageStyle = stage ? getComputedStyle(stage) : null;
  const pageWidth = parseFloat(stageStyle?.getPropertyValue('--reader-page-width') || '') || host.clientWidth || 540;
  const flowHeight = parseFloat(stageStyle?.getPropertyValue('--reader-flow-height') || '') || host.clientHeight || 680;
  const vertical = reader.layoutConfig.verticalText === true && reader.layoutConfig.direction !== 'vertical';
  return resolveEpubColumnGeometry(pageWidth, flowHeight, vertical);
}

function readThemeInkColor(host: HTMLElement): string | undefined {
  const style = getComputedStyle(host);
  const ink = style.getPropertyValue('--md-reader-ink').trim() || style.color?.trim();
  return ink || undefined;
}

function readThemeLinkColor(host: HTMLElement): string | undefined {
  const linkColor = getComputedStyle(host).getPropertyValue('--md-primary').trim();
  return linkColor || undefined;
}

function syncView(forceStyleUpdate = false) {
  const host = hostRef.value;
  const book = reader.currentBook;
  if (!host || !book || !shadowRoot) return;

  const chapterIndex = Number(props.page.chapterIndex);
  const chapter = Number.isInteger(chapterIndex) ? book.chapters?.[chapterIndex] : undefined;
  if (!chapter) return;

  const shadowHtml = chapter.shadowHtml || chapter.htmlContent || '';
  if (forceStyleUpdate || !cachedGeometry) {
    cachedGeometry = readCurrentGeometry(host);
  }
  const geometry = cachedGeometry;
  const chapterChanged = mountedBookId !== book.id
    || mountedChapterIndex !== chapterIndex
    || mountedShadowHtml !== shadowHtml;

  if (chapterChanged) {
    const mounted = mountEpubChapterDom(shadowRoot, shadowHtml, chapterIndex, false);
    columnsEl = mounted.columns;
    mountedBookId = book.id;
    mountedChapterIndex = chapterIndex;
    mountedShadowHtml = shadowHtml;
    lastAppliedHighlightKey = '';
  }

  if (chapterChanged || forceStyleUpdate) {
    const darkSurface = theme.readerSurfaceMode === 'settings' && theme.effectiveSurfaceMode === 'dark';
    const userOptions = resolveEpubUserOptions(reader.layoutConfig, {
      inkColor: readThemeInkColor(host),
      linkColor: readThemeLinkColor(host),
      darkSurface
    });
    applyEpubShadowStyles(shadowRoot, book, chapter, geometry, userOptions);
  }

  if (columnsEl) {
    columnsEl.style.transform = epubColumnTransform(Number(props.page.columnIndex) || 0, geometry);
  }
  syncTtsHighlight(chapterChanged || forceStyleUpdate);
}

onMounted(() => {
  const host = hostRef.value;
  if (!host) return;
  shadowRoot = host.shadowRoot || host.attachShadow({ mode: 'open' });
  syncView(true);
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => syncView(true));
    resizeObserver.observe(host);
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  columnsEl = null;
  shadowRoot = null;
  cachedGeometry = null;
});

watch(() => props.page, () => syncView(false));

watch(
  () => [
    reader.layoutConfig.fontSize,
    reader.layoutConfig.fontFamily,
    reader.layoutConfig.latinFontFamily,
    reader.layoutConfig.lineHeight,
    reader.layoutConfig.pageMargin,
    reader.layoutConfig.spread,
    reader.layoutConfig.verticalText,
    theme.readerSurfaceMode,
    theme.surfaceMode,
    theme.effectiveSurfaceMode,
    theme.themeColor
  ],
  () => syncView(true)
);

watch(
  () => [tts.isActive, tts.bookId, tts.chapterIndex, tts.currentText, tts.settings.preferRubyText, props.activeSlot],
  () => syncTtsHighlight(false)
);

watch(
  () => tts.followPaused,
  (paused, prevPaused) => {
    // 同章内点击「回到朗读位置」时强制重发 columnIndex，防止停在第 0 栏
    if (prevPaused && !paused && props.activeSlot) {
      syncTtsHighlight(true);
    }
  }
);
</script>
