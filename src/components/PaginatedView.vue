<template>
  <!-- 鼠标 / 触屏手势层：左右窄边（最多 20% 且不超过 180px）翻页，中间区域切换工具栏
       z-30 必须高于翻页舞台激活层的 z-20，否则指针事件会被图片层吃掉 -->
  <div
    ref="gestureEl"
    class="reader-gesture-layer absolute inset-0 z-30 select-none"
    @click.stop.prevent="onClick"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerleave="onPointerLeave"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
    @lostpointercapture="onPointerCancel"
    @dragstart.prevent
    @contextmenu.prevent="onContextMenu"
  ></div>

  <!-- Hardware-Accelerated Double-Buffer Stage -->
  <div ref="pageStage" data-reader-stage @click="onContentLink" class="relative w-full h-full overflow-hidden select-none">
    <div
      v-for="slot in [0, 1]"
      :key="slot"
      :ref="el => { if (el) stageEls[slot] = el as HTMLElement; }"
      class="stage-buffer-layer"
      :class="slot === 0 ? 'z-20' : 'z-10 pointer-events-none'"
      :style="slot === 0 ? 'opacity: 1; transform: translate3d(0,0,0);' : 'opacity: 0; transform: translate3d(0,0,0);'"
    >
      <Transition name="custom-background-fade">
        <div v-if="background" :key="background.assetId" class="custom-background" :style="background.style" aria-hidden="true"></div>
      </Transition>
      <!-- Manga: 1P Single -->
      <template v-if="isManga">
        <div class="w-full h-full items-center justify-center overflow-hidden" :class="slotVMs[slot] && slotVMs[slot].mode === 'single' ? 'flex' : 'hidden'">
          <img :ref="el => { if (el) imgEls[slot].single = el as HTMLImageElement; }" crossorigin="anonymous" class="manga-page-img h-full w-auto max-w-full object-contain select-none" />
        </div>
        <!-- Manga: 2P Double -->
        <div class="w-full h-full items-center justify-center overflow-hidden" :class="slotVMs[slot] && slotVMs[slot].mode === 'double' ? 'flex' : 'hidden'">
          <div class="flex items-center justify-center w-full h-full relative">
            <div class="flex-1 min-w-0 h-full flex items-center justify-end overflow-hidden">
              <img :ref="el => { if (el) imgEls[slot].left = el as HTMLImageElement; }" crossorigin="anonymous" class="manga-page-img h-full max-h-full w-auto max-w-full object-contain object-right select-none" />
            </div>
            <div class="flex-1 min-w-0 h-full flex items-center justify-start overflow-hidden">
              <img :ref="el => { if (el) imgEls[slot].right = el as HTMLImageElement; }" crossorigin="anonymous" class="manga-page-img h-full max-h-full w-auto max-w-full object-contain object-left select-none" />
            </div>
          </div>
        </div>
      </template>

      <!-- Novel: 纸面排版（单页 / 双页共用同一套几何，变量由舞台下发） -->
      <template v-else>
        <div class="reader-spread" :class="{ 'is-single': slotVMs[slot] && slotVMs[slot].mode === 'single' }">
          <template v-if="slotVMs[slot] && slotVMs[slot].mode === 'double'">
            <NovelCard :page="slotVMs[slot].left!" :active-slot="slot === reader.activeBufferSlot" @tts-highlight="onTtsHighlight" />
            <NovelCard :page="slotVMs[slot].right!" :active-slot="slot === reader.activeBufferSlot" @tts-highlight="onTtsHighlight" />
          </template>
          <NovelCard
            v-else-if="slotVMs[slot] && slotVMs[slot].single"
            :page="slotVMs[slot].single!"
            :active-slot="slot === reader.activeBufferSlot"
            @tts-highlight="onTtsHighlight"
          />
        </div>
      </template>
    </div>

    <TtsHoverPreviewOverlay
      v-if="!isManga"
      style="z-index: 24"
      variant="active"
      :rects="ttsActiveHighlight.rects"
      :preview-key="ttsActiveHighlight.key"
      :vertical="isVerticalNovel"
      :immediate="ttsActiveHighlight.immediate"
    />

    <TtsHoverPreviewOverlay
      v-if="!isManga"
      style="z-index: 25"
      :rects="ttsHoverPreview.rects"
      :preview-key="ttsHoverPreview.key"
      :vertical="isVerticalNovel"
    />

    <header
      v-if="!isManga && !opening && runningHeaderTitle"
      class="reader-running-header"
      :class="{ 'is-hidden': ui.readerChromeVisible }"
      aria-hidden="true"
    >
      <Transition name="reader-title-swap" mode="out-in">
        <MdFadeText :key="runningHeaderTitle" class="reader-running-header-title">{{ runningHeaderTitle }}</MdFadeText>
      </Transition>
    </header>

    <ReaderFooter />
    <TtsContextMenu
      :open="ttsMenu.open"
      :x="ttsMenu.x"
      :y="ttsMenu.y"
      @start="startTtsFromContextMenu"
      @close="closeTtsContextMenu"
    />
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 双缓冲翻页引擎（原 renderer.js 的 Vue 化）
   ----------------------------------------------------------------------------
   两个 buffer 槽位交替上屏：先在离屏槽位填充内容并解码图片，再用 Web
   Animations API 在合成器线程跑翻页动画，动画结束后才后台预解码后续页。
   buffer 槽位的显隐 / z-index / transform 全部直操作 ref DOM，不经响应式，
   避免 Vue 重渲染打断进行中的动画。
   ========================================================================== */

import { shallowRef, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import type { DecodedBackground } from '../composables/useBackground.ts';
import { useThemeStore } from '../stores/theme.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useUiStore } from '../stores/ui.ts';
import { collectActiveTtsHighlightRects, isPointInHoverRects, resolveSegmentRectsAtPoint, resolveSegmentTextAtPoint, type TtsHoverRect } from '../services/ttsHighlight.ts';
import { normalizeReadableText } from '../services/ttsText.ts';
import { useViewport } from '../composables/useViewport.ts';
import { isAndroid } from '../services/platform.ts';
import { createPriorityQueue, type TaskPriority } from '../services/priorityQueue.ts';
import { ensurePageUrlLoaded, decodePageImage, releaseDistantPageUrls, type MangaPageItem } from '../services/pagination.ts';
import { resolveProseStyle, resolveReaderMetrics, resolveReaderFolios, type ReaderFolio } from '../services/readerLayout.ts';
import { epubLinkAtPoint } from '../services/epubLinks.ts';
import { PREVIEW_LONG_PRESS_MS, PREVIEW_LONG_PRESS_SLOP, readerImageAtPoint, resolvePreviewGesture, shouldOpenPreviewOnTap } from '../services/readerImagePreview.ts';
import { classifyReaderGesture } from '../services/readerGestures.ts';
import { logRuntimeOperation } from '../services/runtimeLogs.ts';
import { createPageTurn, type PageTurnController } from '../services/pageTurn.ts';
import { captureMangaSnapshot, captureNativeStageSnapshot, createPageSnapshotCache, type PageSnapshotTexture, type SnapshotPageNumbers } from '../services/pageSnapshot.ts';
import { disposeWebGLCurlRenderer } from '../services/pageTurnWebGL.ts';
import { pageTurnTarget, shouldCommitCoverSlide, shouldCommitCurlTurn, type TurnSide } from '../services/pageTurnGeometry.ts';
import { prefersReducedMotion } from '../services/spring.ts';
import { decodeVisibleReaderImages, standaloneCover } from '../services/readerTransition.ts';
import { clearOriginalImageSource, enhanceImageElement, getOriginalImageSource, IMAGE_ENHANCE_ENABLED, restoreOriginalImageElement } from '../services/imageUpscaler.ts';
import NovelCard from './NovelCard.vue';
import ReaderFooter from './ReaderFooter.vue';
import TtsContextMenu from './TtsContextMenu.vue';
import TtsHoverPreviewOverlay from './TtsHoverPreviewOverlay.vue';
import type { Book, ReaderPage } from '../types.ts';
import MdFadeText from './MdFadeText.vue';

interface SlotVM {
  mode: 'single' | 'double';
  folios: ReaderFolio[];
  single?: ReaderPage;
  left?: ReaderPage;
  right?: ReaderPage;
  singleLabel?: string;
  leftLabel?: string;
  rightLabel?: string;
  total: number;
}

const props = defineProps<{ opening?: boolean; background?: DecodedBackground }>();
const emit = defineEmits<{
  'first-frame': [book: Book, ready: boolean, cover?: HTMLImageElement | null];
  'page-shown': [slot: HTMLElement | null];
}>();
const reader = useReaderStore();
const theme = useThemeStore();
const tts = useTtsStore();
const ui = useUiStore();

const ttsMenu = shallowRef<{ open: boolean; x: number; y: number; chapterIndex: number; textPrefix: string }>({
  open: false,
  x: 0,
  y: 0,
  chapterIndex: 0,
  textPrefix: ''
});
const ttsHoverPreview = shallowRef<{ key: string; rects: TtsHoverRect[] }>({ key: '', rects: [] });
const ttsActiveHighlight = shallowRef<{ key: string; rects: TtsHoverRect[]; immediate: boolean }>({ key: '', rects: [], immediate: false });
let ttsHoverRaf = 0;
let ttsHoverPendingPoint: { x: number; y: number } | null = null;
let ttsHoverClientRects: TtsHoverRect[] = [];
let ttsActiveSyncRaf = 0;
let ttsActiveSyncImmediate = false;
const isVerticalNovel = computed(() => !isManga.value && reader.layoutConfig.verticalText === true && reader.layoutConfig.direction !== 'vertical');

function clearTtsActiveHighlight(immediate = false) {
  if (ttsActiveSyncRaf) {
    cancelAnimationFrame(ttsActiveSyncRaf);
    ttsActiveSyncRaf = 0;
  }
  ttsActiveSyncImmediate = false;
  if (ttsActiveHighlight.value.key || ttsActiveHighlight.value.rects.length) {
    ttsActiveHighlight.value = { key: '', rects: [], immediate };
  }
}

function syncTtsActiveHighlight(immediate = false) {
  const draggingHorizontal = drag.active && drag.axis === 'x';
  if (
    isManga.value
    || !tts.isActive
    || tts.bookId !== reader.currentBook?.id
    || !tts.currentText
    || props.opening
    || draggingHorizontal
    || activePaperTurn
    || gesturePreview
    || renderBusy
    || pendingRender
  ) {
    clearTtsActiveHighlight(immediate || Boolean(draggingHorizontal || activePaperTurn || gesturePreview || renderBusy || pendingRender));
    return;
  }
  const stage = activeStageEl();
  const stageRect = pageStage.value?.getBoundingClientRect();
  if (!stage || !stageRect || stageRect.width <= 0 || stageRect.height <= 0) {
    clearTtsActiveHighlight(immediate);
    return;
  }
  const verticalText = isVerticalNovel.value;
  const collected: TtsHoverRect[] = [];

  for (const host of stage.querySelectorAll<HTMLElement>('.epub-shadow-host, .epub-column-host')) {
    const shadow = host.shadowRoot;
    if (!shadow) continue;
    const clipEl = shadow.querySelector<HTMLElement>('.epub-viewport') || host;
    const clipRect = clipEl.getBoundingClientRect();
    if (clipRect.width <= 0 || clipRect.height <= 0) continue;
    const rects = collectActiveTtsHighlightRects(shadow, { clipRect, verticalText });
    for (const r of rects) {
      collected.push({
        left: r.left - stageRect.left,
        top: r.top - stageRect.top,
        width: r.width,
        height: r.height
      });
    }
  }

  for (const flow of stage.querySelectorAll<HTMLElement>('.reader-page-flow[data-chapter-index]:not(.epub-shadow-host)')) {
    const clipRect = flow.getBoundingClientRect();
    if (clipRect.width <= 0 || clipRect.height <= 0) continue;
    const rects = collectActiveTtsHighlightRects(flow, { clipRect, verticalText });
    for (const r of rects) {
      collected.push({
        left: r.left - stageRect.left,
        top: r.top - stageRect.top,
        width: r.width,
        height: r.height
      });
    }
  }

  if (!collected.length) {
    clearTtsActiveHighlight(immediate);
    return;
  }
  ttsActiveHighlight.value = {
    key: `${tts.chapterIndex}:${tts.currentText}`,
    rects: collected,
    immediate
  };
}

function scheduleTtsActiveHighlightSync(immediate = false) {
  if (!tts.isActive) {
    clearTtsActiveHighlight(immediate);
    return;
  }
  if (immediate) ttsActiveSyncImmediate = true;
  if (ttsActiveSyncRaf) return;
  ttsActiveSyncRaf = requestAnimationFrame(() => {
    ttsActiveSyncRaf = 0;
    const snap = ttsActiveSyncImmediate;
    ttsActiveSyncImmediate = false;
    syncTtsActiveHighlight(snap);
  });
}

function clearTtsHoverPreview() {
  if (ttsHoverRaf) {
    cancelAnimationFrame(ttsHoverRaf);
    ttsHoverRaf = 0;
  }
  ttsHoverPendingPoint = null;
  ttsHoverClientRects = [];
  if (ttsHoverPreview.value.key || ttsHoverPreview.value.rects.length) {
    ttsHoverPreview.value = { key: '', rects: [] };
  }
  if (gestureEl.value?.style.cursor === 'pointer') {
    setGestureCursor('');
  }
}

function closeTtsContextMenu() {
  if (!ttsMenu.value.open) return;
  ttsMenu.value = { ...ttsMenu.value, open: false };
}

function startTtsFromContextMenu() {
  const { chapterIndex, textPrefix } = ttsMenu.value;
  closeTtsContextMenu();
  void tts.startFromTextPrefix(chapterIndex, textPrefix);
}

function probeReadingTextAtPoint(x: number, y: number): { chapterIndex: number; textPrefix: string } | null {
  const stage = activeStageEl();
  if (!stage) return null;
  const preferRubyText = tts.settings.preferRubyText;
  const verticalText = reader.layoutConfig.verticalText === true && reader.layoutConfig.direction !== 'vertical';

  // 优先扫描当前激活槽位内的 EPUB Shadow DOM 多栏卡片（绕过 WebKit caretRangeFromPoint 无法穿透 Shadow DOM 的限制）
  for (const host of stage.querySelectorAll<HTMLElement>('.epub-shadow-host, .epub-column-host')) {
    const shadow = host.shadowRoot;
    if (!shadow) continue;
    const clipEl = shadow.querySelector<HTMLElement>('.epub-viewport') || host;
    const clipRect = clipEl.getBoundingClientRect();
    if (clipRect.width <= 0 || clipRect.height <= 0) continue;
    if (x < clipRect.left - 24 || x > clipRect.right + 24 || y < clipRect.top - 24 || y > clipRect.bottom + 24) {
      continue;
    }
    const docEl = shadow.querySelector<HTMLElement>('.epub-doc[data-chapter-index]');
    const chapterIndex = Number(docEl?.getAttribute('data-chapter-index') ?? host.getAttribute('data-chapter-index'));
    if (!Number.isInteger(chapterIndex) || chapterIndex < 0) continue;
    const textPrefix = resolveSegmentTextAtPoint(shadow, x, y, {
      preferRubyText,
      clipRect,
      verticalText
    });
    if (textPrefix) return { chapterIndex, textPrefix };
  }

  for (const flow of stage.querySelectorAll<HTMLElement>('.reader-page-flow[data-chapter-index]:not(.epub-shadow-host)')) {
    const rect = flow.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (x < rect.left - 24 || x > rect.right + 24 || y < rect.top - 24 || y > rect.bottom + 24) {
      continue;
    }
    const chapterIndex = Number(flow.getAttribute('data-chapter-index'));
    if (!Number.isInteger(chapterIndex) || chapterIndex < 0) continue;
    const textPrefix = resolveSegmentTextAtPoint(flow, x, y, {
      preferRubyText,
      clipRect: rect,
      verticalText
    });
    if (textPrefix) return { chapterIndex, textPrefix };
  }

  return null;
}

function probeReadingRectsAtPoint(x: number, y: number): { chapterIndex: number; textPrefix: string; rects: TtsHoverRect[]; isSpeakingActive: boolean } | null {
  const stage = activeStageEl();
  if (!stage) return null;
  const preferRubyText = tts.settings.preferRubyText;
  const verticalText = isVerticalNovel.value;

  for (const host of stage.querySelectorAll<HTMLElement>('.epub-shadow-host, .epub-column-host')) {
    const shadow = host.shadowRoot;
    if (!shadow) continue;
    const clipEl = shadow.querySelector<HTMLElement>('.epub-viewport') || host;
    const clipRect = clipEl.getBoundingClientRect();
    if (clipRect.width <= 0 || clipRect.height <= 0) continue;
    if (x < clipRect.left - 24 || x > clipRect.right + 24 || y < clipRect.top - 24 || y > clipRect.bottom + 24) {
      continue;
    }
    const docEl = shadow.querySelector<HTMLElement>('.epub-doc[data-chapter-index]');
    const chapterIndex = Number(docEl?.getAttribute('data-chapter-index') ?? host.getAttribute('data-chapter-index'));
    if (!Number.isInteger(chapterIndex) || chapterIndex < 0) continue;
    const result = resolveSegmentRectsAtPoint(shadow, x, y, {
      preferRubyText,
      clipRect,
      verticalText
    });
    if (result) return { chapterIndex, ...result };
  }

  for (const flow of stage.querySelectorAll<HTMLElement>('.reader-page-flow[data-chapter-index]:not(.epub-shadow-host)')) {
    const rect = flow.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (x < rect.left - 24 || x > rect.right + 24 || y < rect.top - 24 || y > rect.bottom + 24) {
      continue;
    }
    const chapterIndex = Number(flow.getAttribute('data-chapter-index'));
    if (!Number.isInteger(chapterIndex) || chapterIndex < 0) continue;
    const result = resolveSegmentRectsAtPoint(flow, x, y, {
      preferRubyText,
      clipRect: rect,
      verticalText
    });
    if (result) return { chapterIndex, ...result };
  }

  return null;
}

function runTtsHoverProbe() {
  ttsHoverRaf = 0;
  const pt = ttsHoverPendingPoint;
  ttsHoverPendingPoint = null;
  if (!pt || !isTtsDirectJumpActive() || drag.active || activePaperTurn || gesturePreview || renderBusy || pendingRender || ui.imagePreview || ttsMenu.value.open) {
    clearTtsHoverPreview();
    return;
  }
  const bounds = gestureEl.value?.getBoundingClientRect();
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
    clearTtsHoverPreview();
    setGestureCursor('');
    return;
  }
  const target = readerImageAtPoint(activeStageEl(), pt.x, pt.y);
  if (target && shouldOpenPreviewOnTap(target, pt.x, pt.y, bounds)) {
    clearTtsHoverPreview();
    setGestureCursor('zoom-in');
    return;
  }
  if ((reader.currentBook?.format === 'epub' || reader.currentBook?.format === 'chm') && epubLinkAtPoint(activeStageEl(), pt.x, pt.y)) {
    clearTtsHoverPreview();
    setGestureCursor('pointer');
    return;
  }
  const stageRect = pageStage.value?.getBoundingClientRect();
  if (!stageRect || stageRect.width <= 0 || stageRect.height <= 0) {
    clearTtsHoverPreview();
    return;
  }
  const hit = probeReadingRectsAtPoint(pt.x, pt.y);
  if (!hit || hit.isSpeakingActive || !hit.rects.length) {
    clearTtsHoverPreview();
    return;
  }
  ttsHoverClientRects = hit.rects;
  const nextKey = `${hit.chapterIndex}:${hit.textPrefix}`;
  if (ttsHoverPreview.value.key !== nextKey) {
    const localRects = hit.rects.map(r => ({
      left: r.left - stageRect.left,
      top: r.top - stageRect.top,
      width: r.width,
      height: r.height
    }));
    ttsHoverPreview.value = { key: nextKey, rects: localRects };
  }
  setGestureCursor('pointer');
}

function scheduleTtsHoverProbe(x: number, y: number) {
  ttsHoverPendingPoint = { x, y };
  if (!ttsHoverRaf) {
    ttsHoverRaf = requestAnimationFrame(runTtsHoverProbe);
  }
}

function isTtsDirectJumpActive(): boolean {
  return !isManga.value
    && Boolean(reader.currentBook?.id)
    && !reader.openingBook
    && !ui.readerDrawerOpen
    && tts.isActive
    && tts.bookId === reader.currentBook?.id;
}

function tryStartTtsAtPoint(x: number, y: number): boolean {
  if (!isTtsDirectJumpActive()) return false;
  const hit = probeReadingTextAtPoint(x, y);
  if (!hit) return false;
  closeTtsContextMenu();
  void tts.startFromTextPrefix(hit.chapterIndex, hit.textPrefix);
  return true;
}

let lastTouchTap = { time: 0, x: 0, y: 0, toggledChrome: false };
let lastMouseTap = { time: 0, x: 0, y: 0, toggledChrome: false };

function onContextMenu(event: MouseEvent) {
  clearTtsHoverPreview();
  if (isManga.value || !reader.currentBook || reader.openingBook || ui.readerDrawerOpen) return;
  const hit = probeReadingTextAtPoint(event.clientX, event.clientY);
  if (!hit) {
    closeTtsContextMenu();
    return;
  }
  ttsMenu.value = {
    open: true,
    x: event.clientX,
    y: event.clientY,
    chapterIndex: hit.chapterIndex,
    textPrefix: hit.textPrefix
  };
}

function findChunkedNovelPageForText(chapterIndex: number, targetText: string): number {
  const needle = normalizeReadableText(targetText).replace(/ /g, '');
  if (!needle) return -1;
  const pages = reader.activePages;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (p.chapterIndex !== chapterIndex || p.type === 'epub-column' || !p.html) continue;
    const plain = normalizeReadableText(String(p.html).replace(/<[^>]+>/g, ' ')).replace(/ /g, '');
    if (plain.includes(needle)) return i;
  }
  return -1;
}

let lastKnownTtsLoc: {
  bookId: string;
  chapterIndex: number;
  text: string;
  columnIndex?: number;
  pageNumber?: number;
} | null = null;

function isTtsHighlightInSpread(
  spread: ReaderPage[],
  loc: { chapterIndex: number; columnIndex?: number; pageNumber?: number }
): boolean {
  if (typeof loc.columnIndex === 'number') {
    return spread.some(p => p.chapterIndex === loc.chapterIndex && (p.columnIndex ?? 0) === loc.columnIndex);
  }
  if (typeof loc.pageNumber === 'number') {
    return spread.some(p => p.chapterIndex === loc.chapterIndex && p.pageNumber === loc.pageNumber);
  }
  return spread.some(p => p.chapterIndex === loc.chapterIndex);
}

function syncFollowPausedWithCurrentSpread() {
  if (isManga.value || !tts.isActive || tts.bookId !== reader.currentBook?.id || !tts.followPaused) return;
  if (props.opening || !reader.activePages.length) return;
  const spread = reader.getSpreadPair(reader.currentIndex);
  if (
    lastKnownTtsLoc
    && lastKnownTtsLoc.bookId === tts.bookId
    && lastKnownTtsLoc.chapterIndex === tts.chapterIndex
    && lastKnownTtsLoc.text === tts.currentText
  ) {
    if (isTtsHighlightInSpread(spread, lastKnownTtsLoc)) {
      tts.setFollowPaused(false);
    }
    return;
  }
  const isEpubCol = spread.some(p => p.type === 'epub-column');
  if (!isEpubCol && tts.currentText) {
    const targetPage = findChunkedNovelPageForText(tts.chapterIndex, tts.currentText);
    if (targetPage >= 0 && spread.some(p => reader.activePages[targetPage] === p)) {
      tts.setFollowPaused(false);
    }
  }
}

function onTtsHighlight(payload: { chapterIndex: number; columnIndex?: number; pageNumber?: number; found: boolean }) {
  invalidateSnapshots();
  if (isManga.value || !tts.isActive || tts.bookId !== reader.currentBook?.id) {
    clearTtsActiveHighlight(false);
    return;
  }
  if (!payload.found || payload.chapterIndex !== tts.chapterIndex) {
    scheduleTtsActiveHighlightSync(false);
    return;
  }

  lastKnownTtsLoc = {
    bookId: tts.bookId,
    chapterIndex: payload.chapterIndex,
    text: tts.currentText,
    columnIndex: payload.columnIndex,
    pageNumber: payload.pageNumber
  };

  const spread = reader.getSpreadPair(reader.currentIndex);
  if (isTtsHighlightInSpread(spread, payload)) {
    if (tts.followPaused) tts.setFollowPaused(false);
    scheduleTtsActiveHighlightSync(false);
    return;
  }
  if (tts.followPaused || typeof payload.columnIndex !== 'number') {
    scheduleTtsActiveHighlightSync(false);
    return;
  }

  const pages = reader.activePages;
  let targetIdx = pages.findIndex(p => p.chapterIndex === payload.chapterIndex && (p.columnIndex ?? 0) === payload.columnIndex);
  if (targetIdx < 0) {
    targetIdx = pages.findIndex(p => p.chapterIndex === payload.chapterIndex && (p.columnIndex ?? 0) >= payload.columnIndex!);
  }
  if (targetIdx >= 0 && targetIdx !== reader.currentIndex) {
    reader.jumpToPage(targetIdx);
  } else {
    scheduleTtsActiveHighlightSync(false);
  }
}

function followTtsInPaginatedView() {
  if (isManga.value || !tts.isActive || tts.bookId !== reader.currentBook?.id || tts.followPaused) return;
  if (props.opening || !reader.activePages.length) return;
  const targetChapter = tts.chapterIndex;
  const spread = reader.getSpreadPair(reader.currentIndex);
  const onTargetChapter = spread.some(p => p.chapterIndex === targetChapter);
  if (!onTargetChapter) {
    void reader.jumpToOutlineEntry(targetChapter);
    return;
  }
  const isEpubCol = spread.some(p => p.type === 'epub-column');
  if (!isEpubCol && tts.currentText) {
    const targetPage = findChunkedNovelPageForText(targetChapter, tts.currentText);
    if (targetPage >= 0 && !spread.some(p => reader.activePages[targetPage] === p)) {
      reader.jumpToPage(targetPage);
    }
  }
}
const { isCompact } = useViewport();
const gestureEl = shallowRef<HTMLElement | null>(null);
const pageStage = shallowRef<HTMLElement | null>(null);
let stageResizeObserver: ResizeObserver | null = null;

const isManga = computed(() => reader.currentBook && reader.currentBook.type === 'manga');
const runningHeaderTitle = computed(() => {
  if (isManga.value) return '';
  const bookTitle = reader.currentBook?.title || '';
  const page = reader.activePages[reader.currentIndex];
  const explicit = String(page?.chapterTitle || '').trim();
  if (explicit && explicit !== bookTitle) return explicit;
  const chapters = reader.currentBook?.chapters;
  const chapterIndex = page?.chapterIndex;
  if (chapters && Number.isInteger(chapterIndex)) {
    const title = String(chapters[chapterIndex as number]?.title || '').trim();
    if (title && title !== bookTitle) return title;
  }
  return bookTitle;
});

// 纸面几何：变量挂在舞台上，两个 buffer 槽位与纸页共同继承。
// 不经过响应式 :style 绑定，避免翻页动画进行中被重渲染改写 transform。
function applyReaderGeometry() {
  const el = pageStage.value;
  if (!el || isManga.value) return;
  const metrics = resolveReaderMetrics({
    width: el.clientWidth,
    height: el.clientHeight,
    layout: reader.layoutConfig,
    compact: isCompact.value
  });
  el.style.setProperty('--reader-pad-x', metrics.padX + 'px');
  el.style.setProperty('--reader-pad-top', metrics.padTop + 'px');
  el.style.setProperty('--reader-pad-bottom', metrics.padBottom + 'px');
  el.style.setProperty('--reader-gutter', metrics.gutter + 'px');
  el.style.setProperty('--reader-page-width', metrics.textWidth + 'px');
  el.style.setProperty('--reader-flow-height', metrics.textHeight + 'px');
  // 双页几何下的单页（章首页 / 封面单排）靠 CSS 占位补出另一栏，保持与苹果图书一致的右栏起始
  el.dataset.readerSpread = metrics.isDouble ? 'double' : 'single';
  el.dataset.readerDirection = reader.layoutConfig.direction;
  const proseStyle = resolveProseStyle(reader.layoutConfig);
  for (const [name, value] of Object.entries(proseStyle)) el.style.setProperty(name, value);
}

// 每个槽位的视图模型：single / double 模式 + 页面 + 阅读顺序标签
const slotVMs = shallowRef<(SlotVM | null)[]>([null, null]);

// 直操作 DOM 引用：stage 层与 manga img（不挂响应式）
const stageEls: (HTMLElement | null)[] = [null, null];
const imgEls: { single: HTMLImageElement | null; left: HTMLImageElement | null; right: HTMLImageElement | null }[] = [{ single: null, left: null, right: null }, { single: null, left: null, right: null }];

// 组件按 书 id+type key 重挂载，首次渲染只填槽位 0、无动画
let initialized = false;
let preloadGeneration = 0;
let displayedIndex = 0;
let pendingRender = 0;
let previewGeneration = 0;
let activePaperTurn: PageTurnController | null = null;
let finishBufferFade: (() => void) | null = null;
const bufferQueue = createPriorityQueue();
const snapshotCache = createPageSnapshotCache(isAndroid ? 6 : 10);
let snapshotGeneration = 0;
let lastStageVisualChangeAt = 0;
let turnOriginY: number | null = null;
// 覆盖滑动依次处理已接收的落点，卷页仍合并到最后一次请求。
let renderRunId = 0;
let renderBusy = false;
const queuedTurns: { direction: string; index: number }[] = [];
let settlingCover = false;
const SKELETON_SHOW_DELAY_MS = 280;
let loadingIndicatorTimer: number | null = null;
let gestureLoadingTimer: number | null = null;
let loadingFadeAnim: Animation | null = null;
let skeletonRevealTimer: number | null = null;
let enhanceGeneration = 0;
function clearLoadingIndicatorTimer() {
  if (loadingIndicatorTimer !== null) {
    window.clearTimeout(loadingIndicatorTimer);
    loadingIndicatorTimer = null;
  }
  if (loadingFadeAnim) {
    try { loadingFadeAnim.cancel(); } catch {}
    loadingFadeAnim = null;
  }
}
function clearGestureLoadingTimer() {
  if (gestureLoadingTimer !== null) {
    window.clearTimeout(gestureLoadingTimer);
    gestureLoadingTimer = null;
  }
}
function clearSkeletonReveal() {
  if (skeletonRevealTimer !== null) {
    window.clearTimeout(skeletonRevealTimer);
    skeletonRevealTimer = null;
  }
  stageEls.forEach(el => el?.classList.remove('is-cover-revealing'));
}
function revealFromSkeleton(slot: number) {
  clearLoadingIndicatorTimer();
  clearGestureLoadingTimer();
  clearSkeletonReveal();
  const el = stageEls[slot];
  if (!el || prefersReducedMotion()) {
    showSlot(slot);
    return;
  }
  const isDouble = el.classList.contains('is-cover-loading-double');
  stageEls.forEach((stage, index) => {
    if (!stage) return;
    stage.classList.remove('is-cover-pending', 'is-cover-loading', 'is-cover-revealing', 'is-cover-loading-double');
    stage.style.opacity = index === slot ? '1' : '0';
    stage.style.transform = 'translate3d(0,0,0)';
    stage.style.zIndex = index === slot ? '20' : '10';
    stage.classList.toggle('pointer-events-none', index !== slot);
  });
  el.classList.add('is-cover-revealing');
  if (isDouble) el.classList.add('is-cover-loading-double');
  if (isManga.value) {
    syncSlotEnhancement(slot, 'high');
    emit('page-shown', el);
  }
  skeletonRevealTimer = window.setTimeout(() => {
    skeletonRevealTimer = null;
    el.classList.remove('is-cover-revealing', 'is-cover-loading-double');
  }, 230);
  if (!isManga.value) scheduleTtsActiveHighlightSync(false);
}
const isSlideLike = (style: string) => style === 'slide' || style === 'push';
const coverEnabled = () => isSlideLike(theme.transitionStyle) && !prefersReducedMotion();
const mobileCover = () => isCompact.value || isAndroid;
interface GesturePreview {
  targetIndex: number;
  nextSlot: number;
  forward: boolean;
  dx: number;
  dy: number;
  ready: Promise<boolean>;
  velocity: number;
  controller: PageTurnController | null;
  commitToken: number | null;
}
let gesturePreview: GesturePreview | null = null;

// 槽位切换后清掉不再使用的 img.src，释放上一页的位图。
// 两个槽位共用同一组 img 节点，隐藏模式里的旧图会一直占内存。
function clearSlotImages(slotIndex: number, keepKeys: string[]) {
  const refs = imgEls[slotIndex];
  for (const key of ['single', 'left', 'right'] as const) {
    const el = refs[key];
    if (!el || keepKeys.includes(key) || !el.getAttribute('src')) continue;
    el.removeAttribute('src');
    el.setAttribute('data-current-src', '');
    el.removeAttribute('data-enhanced-key');
    clearOriginalImageSource(el);
  }
}

function syncSlotEnhancement(slotIndex: number, priority: TaskPriority = 'high') {
  if (!IMAGE_ENHANCE_ENABLED || !isManga.value) return;
  const vm = slotVMs.value[slotIndex];
  if (!vm) return;
  const refs = imgEls[slotIndex];
  const targets = vm.mode === 'single'
    ? [[refs.single, vm.single]] as const
    : [[refs.left, vm.left], [refs.right, vm.right]] as const;
  const mode = reader.layoutConfig.imageEnhance;
  const generation = ++enhanceGeneration;

  if (mode === 'off') {
    let restored = false;
    for (const [img, page] of targets) {
      const pageItem = page?.itemRef as MangaPageItem | undefined;
      if (restoreOriginalImageElement(img, pageItem?.url)) restored = true;
    }
    if (restored) invalidateSnapshots();
    return;
  }

  for (const [img, page] of targets) {
    if (!img) continue;
    const pageItem = page?.itemRef as MangaPageItem | undefined;
    const sourceUrl = getOriginalImageSource(img) || pageItem?.url || '';
    if (!sourceUrl || !img.complete || img.naturalWidth <= 0) continue;
    void enhanceImageElement(img, sourceUrl, mode, {
      priority,
      page: pageItem,
      isStale: () => generation !== enhanceGeneration || reader.layoutConfig.imageEnhance !== mode,
      onApplied: () => invalidateSnapshots()
    });
  }
}

function buildSlotVM(pair: ReaderPage[], total: number): SlotVM {
  const rtl = reader.layoutConfig.direction === 'rtl';
  const folios = resolveReaderFolios(pair, {
    rtl,
    singleOnRight: reader.effectiveDouble && !isManga.value,
    startIndex: Math.max(0, pair[0]?.index ?? ((pair[0]?.pageNumber ?? 1) - 1))
  });
  if (pair.length === 1) {
    return {
      mode: 'single',
      folios,
      single: pair[0],
      singleLabel: rtl ? '[右→左]' : '[左→右]',
      total
    };
  }
  const left = rtl ? pair[1] : pair[0];
  const right = rtl ? pair[0] : pair[1];
  return {
    mode: 'double',
    folios,
    left,
    right,
    leftLabel: rtl ? '左页(后读)' : '左页(先读)',
    rightLabel: rtl ? '右页(先读)' : '右页(后读)',
    total
  };
}

function remapRenderedSpread(index: number, pair: ReaderPage[], total: number) {
  invalidateSnapshots();
  displayedIndex = index;
  const next = slotVMs.value.slice();
  next[reader.activeBufferSlot] = buildSlotVM(pair, total);
  slotVMs.value = next;
  if (!isManga.value) scheduleTtsActiveHighlightSync(true);
}

function isMangaImgReady(image: HTMLImageElement | null, page: ReaderPage | undefined) {
  const url = (page?.itemRef as MangaPageItem | undefined)?.url;
  if (!image || !url) return false;
  return image.getAttribute('data-current-src') === url && image.complete && image.naturalWidth > 0;
}

function isSlotReadyForPair(slotIndex: number, pair: ReaderPage[]) {
  const vm = slotVMs.value[slotIndex];
  if (!vm || !pair.length) return false;
  if (pair.length === 1) {
    if (vm.mode !== 'single' || vm.single !== pair[0]) return false;
    return !isManga.value || isMangaImgReady(imgEls[slotIndex].single, pair[0]);
  }
  const rtl = reader.layoutConfig.direction === 'rtl';
  const left = rtl ? pair[1] : pair[0];
  const right = rtl ? pair[0] : pair[1];
  if (vm.mode !== 'double' || vm.left !== left || vm.right !== right) return false;
  if (!isManga.value) return true;
  return isMangaImgReady(imgEls[slotIndex].left, left) && isMangaImgReady(imgEls[slotIndex].right, right);
}

// Populate a target buffer slot (0 or 1) and decode its images BEFORE starting the transition
async function populateBufferSlot(
  slotIndex: number,
  pair: ReaderPage[],
  total: number,
  valid: () => boolean,
  priority: TaskPriority = 'high'
) {
  if (!props.opening && isSlotReadyForPair(slotIndex, pair)) return true;
  if (isManga.value) {
    for (const p of pair) {
      await ensurePageUrlLoaded(p.itemRef as MangaPageItem, { priority });
    }
  }
  if (!valid()) return false;
  const vm = buildSlotVM(pair, total);
  const next = slotVMs.value.slice();
  next[slotIndex] = vm;
  slotVMs.value = next;
  // 等 Vue 把槽位内容（包装显隐 / 小说 v-html）patch 进 DOM 后再解码或开启动画
  await nextTick();
  if (!valid()) return false;
  clearSlotImages(slotIndex, vm.mode === 'single' ? ['single'] : ['left', 'right']);

  if (!isManga.value) return true;
  const images = imgEls[slotIndex];
  const decode = async (image: HTMLImageElement, page: ReaderPage) => {
    let decoded = await decodePageImage(image, page.itemRef as MangaPageItem, { requireDecode: props.opening, priority });
    if ((!decoded || image.naturalWidth <= 0) && valid()) {
      const item = page.itemRef as MangaPageItem;
      if (!item.url && item.render) {
        await ensurePageUrlLoaded(item, { priority });
        if (!valid()) return false;
        decoded = await decodePageImage(image, item, { requireDecode: props.opening, priority });
      }
    }
    return decoded && image.naturalWidth > 0;
  };
  if (vm.mode === 'single') return decode(images.single!, vm.single!);
  const decoded = await Promise.all([decode(images.left!, vm.left!), decode(images.right!, vm.right!)]);
  return decoded.every(Boolean);
}

// 解码与 Vue patch 按优先级串行进入备用槽：用户翻页（high）始终插队在后台预热（low）之前。
function prepareSlot(
  slot: number,
  pair: ReaderPage[],
  total: number,
  valid: () => boolean,
  requireImages = false,
  priority: TaskPriority = 'high'
) {
  return bufferQueue.enqueue(async () => {
    if (!valid()) return false;
    const decoded = await populateBufferSlot(slot, pair, total, valid, priority);
    return valid() && (!requireImages || decoded);
  }, priority);
}

function showSlot(slot: number, settled = true) {
  clearGestureLoadingTimer();
  clearSkeletonReveal();
  lastStageVisualChangeAt = performance.now();
  stageEls.forEach((element, index) => {
    if (!element) return;
    element.classList.remove('is-cover-pending', 'is-cover-loading', 'is-cover-revealing', 'is-cover-loading-double');
    element.style.opacity = index === slot ? '1' : '0';
    element.style.transform = 'translate3d(0,0,0)';
    element.style.zIndex = index === slot ? '20' : '10';
    element.classList.toggle('pointer-events-none', index !== slot);
  });
  if (settled && isManga.value) {
    syncSlotEnhancement(slot, 'high');
    emit('page-shown', stageEls[slot]);
  } else if (settled && !isManga.value) {
    scheduleTtsActiveHighlightSync(false);
  }
}

function cancelBufferAnimations() {
  // 先同步落到已提交的目标页，避免旧动画的异步 cancel 回调改写复用后的槽位。
  finishBufferFade?.();
  reader.activeTransitionAnims.forEach(animation => { try { animation.cancel(); } catch {} });
  reader.activeTransitionAnims = [];
}

function fadeBuffer(outgoing: HTMLElement, incoming: HTMLElement, slot: number) {
  // 两槽都有不透明纸色；旧页保持完整，新页覆盖淡入，整段转场不会露出空白底。
  outgoing.style.opacity = '1';
  const animation = incoming.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: 200,
    easing: 'cubic-bezier(0.4, 0, 0.2, 1)'
  });
  reader.activeTransitionAnims = [animation];
  return new Promise<void>(resolve => {
    const finish = () => {
      if (finishBufferFade !== finish) return;
      finishBufferFade = null;
      animation.onfinish = null;
      animation.oncancel = null;
      showSlot(slot);
      reader.activeTransitionAnims = [];
      animation.cancel();
      resolve();
    };
    finishBufferFade = finish;
    animation.onfinish = finish;
    animation.oncancel = finish;
  });
}

function stopPaperTurn() {
  clearLoadingIndicatorTimer();
  clearGestureLoadingTimer();
  cancelBufferAnimations();
  previewGeneration++;
  gesturePreview = null;
  activePaperTurn?.destroy();
  activePaperTurn = null;
  settlingCover = false;
  showSlot(reader.activeBufferSlot);
}

function finishPaperTurn(controller: PageTurnController, slot: number) {
  if (activePaperTurn !== controller) return;
  controller.destroy();
  activePaperTurn = null;
  settlingCover = false;
  showSlot(slot);
}

function paperTurnPageNumbers(outgoingSlot: number, incomingSlot: number, targetPair?: ReaderPage[]) {
  const label = pageStage.value?.querySelector<HTMLElement>('.md-reader-footer-pages');
  if (!label || label.closest('.md-reader-footer-row.is-yielded')) return undefined;
  const outgoing = slotVMs.value[outgoingSlot]?.folios;
  const incoming = targetPair ? buildSlotVM(targetPair, reader.activePages.length).folios : slotVMs.value[incomingSlot]?.folios;
  if (!outgoing?.length || !incoming?.length) return undefined;
  return { label, outgoing, incoming, total: reader.activePages.length, showTotal: false };
}

function snapshotKey(index: number) {
  const book = reader.currentBook;
  const stage = pageStage.value;
  const cfg = reader.layoutConfig;
  const footerPages = stage?.querySelector<HTMLElement>('.md-reader-footer-pages');
  return [
    book?.id || '',
    index,
    stage?.clientWidth || 0,
    stage?.clientHeight || 0,
    window.devicePixelRatio || 1,
    cfg.spread,
    cfg.coverOffset,
    cfg.direction,
    cfg.pageMargin,
    cfg.fontSize,
    cfg.fontFamily,
    cfg.latinFontFamily,
    cfg.lineHeight,
    cfg.verticalText ? 'v' : 'h',
    cfg.followBookLayout === false ? 'u' : 'b',
    theme.themeColor,
    theme.readerSurfaceMode,
    theme.surfaceMode,
    theme.effectiveSurfaceMode,
    ui.readerChromeEngaged,
    footerPages?.closest('.md-reader-footer-row.is-yielded') ? 'y' : 'n',
    theme.pureBlackMode,
    snapshotGeneration,
    footerPages?.dataset.pageCountVisible === 'true'
      ? reader.activePages.length
      : 0
  ].join('|');
}

function invalidateSnapshots() {
  snapshotGeneration++;
  snapshotCache.clear();
}

function toSnapshotFolios(
  pageNumbers: ReturnType<typeof paperTurnPageNumbers>,
  useOutgoing: boolean
): SnapshotPageNumbers | undefined {
  if (!pageNumbers) return undefined;
  return {
    label: pageNumbers.label,
    folios: useOutgoing ? pageNumbers.outgoing : pageNumbers.incoming,
    total: pageNumbers.total,
    showTotal: pageNumbers.showTotal
  };
}

interface ResolvedCurlSnapshot {
  snapshot: PageSnapshotTexture | null;
  peelCurrent: boolean;
}

async function resolveCurlSnapshot(options: {
  forward: boolean;
  outgoingSlot: number;
  outgoingIndex: number;
  incomingSlot: number;
  targetIndex: number;
  pageNumbers?: ReturnType<typeof paperTurnPageNumbers>;
  overridePageNumbers?: boolean;
  valid: () => boolean;
}): Promise<ResolvedCurlSnapshot> {
  const stage = pageStage.value;
  const topSlot = options.forward ? options.outgoingSlot : options.incomingSlot;
  const topIndex = options.forward ? options.outgoingIndex : options.targetIndex;
  const slotEl = stageEls[topSlot];
  if (!stage || !slotEl) return { snapshot: null, peelCurrent: false };

  const key = snapshotKey(topIndex);
  const cached = snapshotCache.get(key);
  if (cached) return { snapshot: cached, peelCurrent: false };

  const snapGen = snapshotGeneration;
  if (isManga.value) {
    const snap = captureMangaSnapshot(stage, slotEl, toSnapshotFolios(options.pageNumbers, options.forward), props.background);
    if (snap && options.valid() && snapshotGeneration === snapGen) {
      snapshotCache.set(key, snap);
      return { snapshot: snap, peelCurrent: false };
    }
    snap?.release?.();
    return { snapshot: null, peelCurrent: false };
  }

  // 非漫画冷回翻（上一页未命中缓存）时不再退化成覆盖滑动：
  // 直接复用或零闪烁捕获当前可见页快照，从对侧把当前页卷走露出底下的上一页。
  const peelCurrent = !options.forward;
  const captureIndex = options.outgoingIndex;
  const captureKey = snapshotKey(captureIndex);
  if (peelCurrent) {
    const cachedCurrent = snapshotCache.get(captureKey);
    if (cachedCurrent) return { snapshot: cachedCurrent, peelCurrent: true };
  }
  const captureSlotEl = stageEls[options.outgoingSlot];
  if (!captureSlotEl) return { snapshot: null, peelCurrent: false };

  const waitForPaint = performance.now() - lastStageVisualChangeAt < (isAndroid ? 80 : 34);
  const outgoingFolios = toSnapshotFolios(options.pageNumbers, true);
  const snap = await captureNativeStageSnapshot(stage, {
    background: props.background,
    valid: () => options.valid() && snapshotGeneration === snapGen,
    waitForPaint,
    overridePageNumbers: options.overridePageNumbers && outgoingFolios
      ? { paper: captureSlotEl, info: outgoingFolios }
      : undefined
  });
  if (snap && options.valid() && snapshotGeneration === snapGen && captureKey === snapshotKey(captureIndex)) {
    snapshotCache.set(captureKey, snap);
    return { snapshot: snap, peelCurrent };
  }
  snap?.release?.();
  return { snapshot: null, peelCurrent: false };
}

async function renderReaderViewport(transitionDir: string, targetIndex: number) {
  clearTtsHoverPreview();
  if (initialized) clearTtsActiveHighlight(true);
  const book = reader.currentBook;
  if (!book) return;
  const myToken = ++reader.renderToken;
  const outgoingIndex = displayedIndex;
  const forward = targetIndex > outgoingIndex;
  const preview = gesturePreview?.targetIndex === targetIndex ? gesturePreview : null;
  const originY = turnOriginY ?? 0;
  turnOriginY = null;
  pendingRender = myToken;
  cancelIdlePreload();
  if (!preview) {
    endPointer();
    stopPaperTurn();
  }
  const valid = () => myToken === reader.renderToken && reader.currentBook === book;
  const total = reader.activePages.length;
  const pair = reader.getSpreadPair(targetIndex);
  if (targetIndex === reader.currentIndex) {
    reader.sliderValue = targetIndex;
    if (!props.opening) reader.touchProgress();
    reader.pageIndicator = `${pair.map(p => p.pageNumber).join('-')} / ${total}`;
  }
  try {
    if (!initialized) {
      const ready = await prepareSlot(0, pair, total, valid, props.opening);
      const slot = stageEls[0];
      if (ready && props.opening && !isManga.value && slot && pageStage.value) {
        await decodeVisibleReaderImages(slot, pageStage.value);
      }
      if (!valid()) return;
      if (!ready) {
        emit('first-frame', book, false);
        return;
      }
      initialized = true;
      displayedIndex = targetIndex;
      reader.activeBufferSlot = 0;
      showSlot(0);
      const cover = targetIndex === 0 && pair.length === 1
        ? isManga.value ? imgEls[0].single : standaloneCover(slot?.querySelector('.reader-page-flow') ?? null)
        : null;
      emit('first-frame', book, true, cover);
      scheduleIdlePreload();
      return;
    }
    const prevSlot = reader.activeBufferSlot;
    const nextSlot = preview?.nextSlot ?? 1 - prevSlot;
    const style = theme.transitionStyle;
    let controller: PageTurnController | null = null;
    let pendingPreviewReady: Promise<boolean> | null = null;
    if (preview) {
      if (isSlideLike(style) && preview.controller) {
        // 覆盖滑动已建立跟手控制器：松手立即接管收尾动画，不因图片仍在解码而原地卡顿。
        controller = preview.controller;
        preview.commitToken = myToken;
        if (!isSlotReadyForPair(nextSlot, pair)) pendingPreviewReady = preview.ready;
        gesturePreview = null;
      } else {
        preview.commitToken = myToken;
        gesturePreview = null;
        if (await preview.ready) controller = preview.controller;
        if (!valid()) return;
      }
    }
    let shownLoadingPlaceholder = false;
    clearLoadingIndicatorTimer();
    if (!controller) {
      const shouldShowWait = Boolean(isManga.value) && !isSlotReadyForPair(nextSlot, pair);
      if (shouldShowWait) {
        loadingIndicatorTimer = window.setTimeout(() => {
          loadingIndicatorTimer = null;
          if (!valid()) return;
          const outStage = stageEls[prevSlot];
          const inStage = stageEls[nextSlot];
          if (!inStage) return;
          shownLoadingPlaceholder = true;
          clearSkeletonReveal();
          inStage.classList.add('is-cover-loading');
          inStage.classList.toggle('is-cover-loading-double', pair.length === 2);
          inStage.classList.remove('pointer-events-none');
          inStage.style.transform = 'translate3d(0,0,0)';
          inStage.style.zIndex = '20';
          if (!prefersReducedMotion() && typeof inStage.animate === 'function') {
            if (outStage) {
              outStage.style.opacity = '1';
              outStage.style.zIndex = '10';
              outStage.classList.add('pointer-events-none');
            }
            inStage.style.opacity = '1';
            const anim = inStage.animate([{ opacity: 0 }, { opacity: 1 }], {
              duration: 180,
              easing: 'cubic-bezier(0.2, 0, 0, 1)'
            });
            loadingFadeAnim = anim;
            anim.onfinish = () => {
              if (loadingFadeAnim !== anim) return;
              loadingFadeAnim = null;
              if (outStage) outStage.style.opacity = '0';
            };
            anim.oncancel = () => {
              if (loadingFadeAnim === anim) loadingFadeAnim = null;
            };
          } else {
            inStage.style.opacity = '1';
            if (outStage) {
              outStage.style.opacity = '0';
              outStage.style.zIndex = '10';
              outStage.classList.add('pointer-events-none');
            }
          }
        }, SKELETON_SHOW_DELAY_MS);
      }
      const prepared = await prepareSlot(nextSlot, pair, total, valid);
      if (!valid()) return;
      clearLoadingIndicatorTimer();
      if (!prepared) {
        if (shownLoadingPlaceholder) showSlot(prevSlot);
        return;
      }
    }
    if (!valid()) return;
    const commitSlot = () => {
      reader.activeBufferSlot = nextSlot;
      displayedIndex = targetIndex;
      pendingRender = 0;
    };
    const outEl = stageEls[prevSlot]!;
    const inEl = stageEls[nextSlot]!;
    if (shownLoadingPlaceholder) {
      commitSlot();
      revealFromSkeleton(nextSlot);
      if (isManga.value) releaseDistantPageUrls(book, targetIndex, isAndroid ? 3 : 5);
      if (!drag.active) scheduleIdlePreload();
      return;
    }
    const shouldCreateTurn = !controller && isDirectionalTurn(transitionDir) && (isSlideLike(style) || style === 'curl') && !prefersReducedMotion();
    const pageNumbers = shouldCreateTurn ? paperTurnPageNumbers(prevSlot, nextSlot) : undefined;
    const baseSide: TurnSide = reader.layoutConfig.direction === 'rtl' ? -1 : 1;
    let snapshot: PageSnapshotTexture | null = null;
    let turnForward = forward;
    let turnSide: TurnSide = baseSide;
    if (shouldCreateTurn && style === 'curl') {
      const resolved = await resolveCurlSnapshot({
        forward,
        outgoingSlot: prevSlot,
        outgoingIndex,
        incomingSlot: nextSlot,
        targetIndex,
        pageNumbers,
        overridePageNumbers: true,
        valid
      });
      if (!valid()) return;
      snapshot = resolved.snapshot;
      if (resolved.peelCurrent && snapshot) {
        turnForward = true;
        turnSide = (-baseSide) as TurnSide;
      }
    }
    if (!pendingPreviewReady) commitSlot();
    if (shouldCreateTurn) {
      controller = createPageTurn({
        stage: pageStage.value!,
        outgoing: outEl,
        incoming: inEl,
        style,
        forward: turnForward,
        side: turnSide,
        originY,
        compact: isCompact.value,
        lowPower: isAndroid,
        snapshot,
        pageNumbers
      });
      activePaperTurn = controller;
    }
    if (controller) {
      settlingCover = isSlideLike(style) && !pendingPreviewReady;
      const finished = controller.finish(true, preview?.velocity);
      if (settlingCover && queuedTurns.length) flushQueuedTurn();
      const [completed, previewReady] = pendingPreviewReady
        ? await Promise.all([finished, pendingPreviewReady])
        : [await finished, true];
      if (!completed || !valid()) return;
      if (!previewReady && !await prepareSlot(nextSlot, pair, total, valid, Boolean(isManga.value))) {
        stopPaperTurn();
        return;
      }
      if (!valid()) return;
      if (pendingPreviewReady) commitSlot();
      finishPaperTurn(controller, nextSlot);
    } else {
      const fade = style !== 'none' && transitionDir !== 'none' && !prefersReducedMotion() && typeof inEl.animate === 'function';
      showSlot(nextSlot, !fade);
      if (fade) {
        await fadeBuffer(outEl, inEl, nextSlot);
        if (!valid()) return;
      }
    }
    if (isManga.value) releaseDistantPageUrls(book, targetIndex, isAndroid ? 3 : 5);
    if (!drag.active) scheduleIdlePreload();
  } catch (error) {
    if (!valid()) return;
    console.warn('翻页准备失败', error);
    stopPaperTurn();
    if (!initialized) emit('first-frame', book, false);
    else showSlot(reader.activeBufferSlot);
  } finally {
    if (pendingRender === myToken) {
      clearLoadingIndicatorTimer();
      pendingRender = 0;
    }
  }
}

function isDirectionalTurn(transitionDir: string) {
  return transitionDir === 'enter-from-right' || transitionDir === 'enter-from-left';
}

function clearQueuedTurn() {
  queuedTurns.length = 0;
}

async function runReaderRender(direction: string, index = reader.currentIndex) {
  const runId = ++renderRunId;
  renderBusy = true;
  try {
    await renderReaderViewport(direction, index);
  } finally {
    if (runId === renderRunId) {
      renderBusy = false;
      flushQueuedTurn();
      if (!renderBusy && !activePaperTurn && !gesturePreview && !(drag.active && drag.axis === 'x') && !isManga.value) {
        scheduleTtsActiveHighlightSync(false);
      }
    }
  }
}

function flushQueuedTurn() {
  if (!queuedTurns.length || !reader.currentBook || (renderBusy && !settlingCover)) return;
  const turn = queuedTurns.shift()!;
  void runReaderRender(turn.direction, turn.index);
}

function requestReaderRender(direction: string) {
  if (!reader.currentBook) return;
  // 跳章、重排和滑条定位会废弃之前请求的落点。
  if (!isDirectionalTurn(direction)) {
    clearQueuedTurn();
    void runReaderRender(direction);
    return;
  }
  if (!coverEnabled()) clearQueuedTurn();
  queuedTurns.push({ direction, index: reader.currentIndex });
  flushQueuedTurn();
}

function slideDragOffset(dx: number) {
  if (!drag.slop || !dx) return dx;
  return dx - Math.sign(dx) * Math.min(Math.abs(dx), drag.slop);
}

function prepareGestureTurn() {
  clearTtsActiveHighlight(true);
  const style = drag.style;
  if (!isSlideLike(style) && style !== 'curl') return false;
  const forward = (style === 'curl' || drag.dx === 0) && gesturePreview
    ? gesturePreview.forward
    : (drag.dx < 0) !== reader.isNavigationInverted();
  const visualDx = (isSlideLike(style) || style === 'curl') ? slideDragOffset(drag.dx) : drag.dx;
  if (gesturePreview?.forward === forward) {
    gesturePreview.dx = visualDx;
    gesturePreview.dy = drag.dy;
    gesturePreview.controller?.move(visualDx, drag.dy);
    return true;
  }
  const direction = forward ? 'forward' : 'backward';
  if (dragTargets[direction] === undefined) {
    const step = forward ? reader.getStepSizeForNext() : reader.getStepSizeForPrev();
    dragTargets[direction] = pageTurnTarget(reader.currentIndex, reader.activePages.length, step, forward);
  }
  const targetIndex = dragTargets[direction];
  if (targetIndex === null) return false;
  stopPaperTurn();
  cancelIdlePreload();
  const generation = ++previewGeneration;
  const bookId = reader.currentBook?.id;
  const nextSlot = 1 - reader.activeBufferSlot;
  const side: TurnSide = forward ? (drag.dx < 0 ? 1 : -1) : (drag.dx > 0 ? 1 : -1);
  const bounds = drag.bounds!;
  const y = drag.startY - bounds.top;
  const originY = y < bounds.height * 0.28 ? 0 : y > bounds.height * 0.72 ? bounds.height : y;
  const preview: GesturePreview = { targetIndex, nextSlot, forward, dx: visualDx, dy: drag.dy, ready: Promise.resolve(false), velocity: 0, controller: null, commitToken: null };
  gesturePreview = preview;
  const valid = () => (preview.commitToken !== null
    ? preview.commitToken === reader.renderToken
    : gesturePreview === preview && generation === previewGeneration)
    && reader.currentBook?.id === bookId;
  const pair = reader.getSpreadPair(targetIndex);
  const outgoingSlot = reader.activeBufferSlot;
  const outgoingIndex = displayedIndex;
  const topSlot = forward ? outgoingSlot : nextSlot;
  const topIndex = forward ? outgoingIndex : targetIndex;
  const createController = (pendingContent: boolean, snapshot: PageSnapshotTexture | null = null, peelCurrent = false) => {
    resetStageTransform();
    const incoming = stageEls[nextSlot]!;
    clearGestureLoadingTimer();
    incoming.classList.remove('is-cover-loading', 'is-cover-revealing', 'is-cover-loading-double');
    incoming.classList.toggle('is-cover-pending', pendingContent);
    if (pendingContent && isManga.value) {
      gestureLoadingTimer = window.setTimeout(() => {
        gestureLoadingTimer = null;
        if (!valid()) return;
        incoming.classList.remove('is-cover-pending');
        incoming.classList.add('is-cover-loading');
        incoming.classList.toggle('is-cover-loading-double', pair.length === 2);
      }, SKELETON_SHOW_DELAY_MS);
    }
    const turnForward = peelCurrent && snapshot ? true : forward;
    const turnSide: TurnSide = peelCurrent && snapshot ? (-side as TurnSide) : side;
    const controller = createPageTurn({
      stage: pageStage.value!,
      outgoing: activeStageEl()!,
      incoming,
      style,
      forward: turnForward,
      side: turnSide,
      originY,
      compact: isCompact.value,
      lowPower: isAndroid,
      snapshot,
      pageNumbers: paperTurnPageNumbers(outgoingSlot, nextSlot, pendingContent ? pair : undefined)
    });
    activePaperTurn = controller;
    preview.controller = controller;
    controller.move(preview.dx, preview.dy);
  };
  const alreadyReady = isSlotReadyForPair(nextSlot, pair);
  if (isSlideLike(style)) {
    createController(!alreadyReady);
  }
  if (alreadyReady) {
    if (!isSlideLike(style)) {
      const pageNumbers = paperTurnPageNumbers(outgoingSlot, nextSlot);
      const cached = snapshotCache.get(snapshotKey(topIndex));
      if (cached) {
        createController(false, cached, false);
      } else if (!forward && !isManga.value) {
        const cachedCurrent = snapshotCache.get(snapshotKey(outgoingIndex));
        if (cachedCurrent) {
          createController(false, cachedCurrent, true);
        } else {
          preview.ready = resolveCurlSnapshot({
            forward,
            outgoingSlot,
            outgoingIndex,
            incomingSlot: nextSlot,
            targetIndex,
            pageNumbers,
            valid
          }).then(resolved => {
            if (!valid()) return false;
            createController(false, resolved.snapshot, resolved.peelCurrent);
            return true;
          });
          return true;
        }
      } else if (isManga.value) {
        const snap = captureMangaSnapshot(pageStage.value!, stageEls[topSlot]!, toSnapshotFolios(pageNumbers, forward), props.background);
        if (snap) snapshotCache.set(snapshotKey(topIndex), snap);
        createController(false, snap, false);
      } else {
        preview.ready = resolveCurlSnapshot({
          forward,
          outgoingSlot,
          outgoingIndex,
          incomingSlot: nextSlot,
          targetIndex,
          pageNumbers,
          valid
        }).then(resolved => {
          if (!valid()) return false;
          createController(false, resolved.snapshot, resolved.peelCurrent);
          return true;
        });
        return true;
      }
    }
    preview.ready = Promise.resolve(true);
    return true;
  }
  const preloadSnapshot = style === 'curl' && !isManga.value
    ? resolveCurlSnapshot({
        forward,
        outgoingSlot,
        outgoingIndex,
        incomingSlot: nextSlot,
        targetIndex,
        pageNumbers: paperTurnPageNumbers(outgoingSlot, nextSlot, pair),
        valid
      })
    : null;
  preview.ready = prepareSlot(nextSlot, pair, reader.activePages.length, valid, Boolean(isManga.value)).then(async ready => {
    if (!valid()) return false;
    clearGestureLoadingTimer();
    if (!ready) {
      if (isSlideLike(style)) stageEls[nextSlot]?.classList.remove('is-cover-pending', 'is-cover-loading', 'is-cover-loading-double');
      return false;
    }
    if (isSlideLike(style)) {
      const targetStage = stageEls[nextSlot];
      targetStage?.classList.remove('is-cover-pending');
      if (targetStage?.classList.contains('is-cover-loading') && !prefersReducedMotion()) {
        targetStage.classList.remove('is-cover-loading');
        clearSkeletonReveal();
        targetStage.classList.add('is-cover-revealing');
        skeletonRevealTimer = window.setTimeout(() => {
          skeletonRevealTimer = null;
          targetStage.classList.remove('is-cover-revealing', 'is-cover-loading-double');
        }, 230);
      } else {
        targetStage?.classList.remove('is-cover-loading', 'is-cover-loading-double');
      }
      return true;
    }
    const pageNumbers = paperTurnPageNumbers(outgoingSlot, nextSlot);
    const resolved = preloadSnapshot
      ? await preloadSnapshot
      : await resolveCurlSnapshot({
          forward,
          outgoingSlot,
          outgoingIndex,
          incomingSlot: nextSlot,
          targetIndex,
          pageNumbers,
          valid
        });
    if (!valid()) return false;
    createController(false, resolved.snapshot, resolved.peelCurrent);
    return true;
  }).catch(error => {
    if (valid()) {
      clearGestureLoadingTimer();
      console.warn('跟手翻页准备失败', error);
      if (preview.commitToken === null) stopPaperTurn();
    }
    return false;
  });
  return true;
}

function cancelGestureTurn(velocity = 0) {
  clearGestureLoadingTimer();
  const controller = gesturePreview?.controller;
  previewGeneration++;
  gesturePreview = null;
  if (controller) {
    void controller.finish(false, velocity).then(completed => {
      if (completed) { finishPaperTurn(controller, reader.activeBufferSlot); scheduleIdlePreload(); }
    });
  } else {
    resetStageTransform();
    if (!isManga.value) scheduleTtsActiveHighlightSync(false);
    scheduleIdlePreload();
  }
}

// 保持少量已解码 Image 引用，避免 Blink 在翻页前回收离屏解码位图。
const predecodedImages = new Map<string, HTMLImageElement>();
const MAX_PREDECODED_IMAGES = isAndroid ? 4 : 6;

async function predecodeImageUrl(url: string) {
  if (!url) return;
  const existing = predecodedImages.get(url);
  if (existing) {
    predecodedImages.delete(url);
    predecodedImages.set(url, existing);
    return;
  }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  img.src = url;
  if (img.decode) {
    try { await img.decode(); } catch (e) {}
  }
  predecodedImages.set(url, img);
  while (predecodedImages.size > MAX_PREDECODED_IMAGES) {
    const oldest = predecodedImages.keys().next().value;
    if (oldest !== undefined) predecodedImages.delete(oldest);
  }
}

// Background Preloader: Only runs AFTER page turn animation completes so animation never drops a frame!
function cancelIdlePreload() {
  preloadGeneration++;
  clearTimeout(reader.preloadTimer ?? undefined);
  reader.preloadTimer = null;
}

async function warmSpareSlot(startIndex: number, stillIdle: () => boolean) {
  const total = reader.activePages.length;
  const nextTarget = pageTurnTarget(startIndex, total, reader.getStepSizeForNext(), true);
  const prevTarget = pageTurnTarget(startIndex, total, reader.getStepSizeForPrev(), false);
  const warmTarget = nextTarget ?? prevTarget;
  if (warmTarget !== null && stillIdle()) {
    const spareSlot = 1 - reader.activeBufferSlot;
    const warmPair = reader.getSpreadPair(warmTarget);
    if (!isSlotReadyForPair(spareSlot, warmPair)) {
      await prepareSlot(spareSlot, warmPair, total, stillIdle, false, 'low');
    }
  }
  return { total, prevTarget, warmTarget };
}

function scheduleIdlePreload() {
  cancelIdlePreload();
  if (props.opening || !reader.currentBook) return;

  const generation = preloadGeneration;
  const startIndex = reader.currentIndex;
  const snapGen = snapshotGeneration;
  const stillIdle = () => generation === preloadGeneration
    && document.visibilityState !== 'hidden'
    && reader.currentIndex === startIndex
    && !drag.active && !renderBusy && !activePaperTurn && !gesturePreview;

  if (reader.currentBook.type !== 'manga') {
    reader.preloadTimer = window.setTimeout(async () => {
      if (!stillIdle() || reader.openingBook) return;
      await warmSpareSlot(startIndex, stillIdle);
      if (!stillIdle() || theme.transitionStyle !== 'curl' || prefersReducedMotion()) return;
      reader.preloadTimer = window.setTimeout(async () => {
        if (!stillIdle() || ui.readerDrawerOpen || reader.openingBook || document.querySelector('dialog[open]')) return;
        const stage = pageStage.value;
        if (!stage) return;
        const key = snapshotKey(startIndex);
        if (snapshotCache.has(key)) return;
        const snap = await captureNativeStageSnapshot(stage, {
          background: props.background,
          valid: () => stillIdle() && snapshotGeneration === snapGen
        });
        if (snap && stillIdle() && snapshotGeneration === snapGen && key === snapshotKey(startIndex)) {
          snapshotCache.set(key, snap);
        } else {
          snap?.release?.();
        }
      }, 100);
    }, 80);
    return;
  }

  const isAndroidPdf = isAndroid && reader.currentBook.format === 'pdf';
  const pagesAhead = isAndroidPdf ? 1 : isAndroid ? 3 : 4;
  const delay = isAndroidPdf ? 180 : isAndroid ? 100 : 120;

  reader.preloadTimer = window.setTimeout(async () => {
    if (!stillIdle()) return;
    // 优先把下一页预填进隐藏备用槽位（低优先级，随时让位于用户主动翻页）
    const { total, prevTarget, warmTarget } = await warmSpareSlot(startIndex, stillIdle);
    const targets: number[] = [];
    if (prevTarget !== null && prevTarget !== warmTarget) targets.push(prevTarget);
    for (let i = 1; i <= pagesAhead; i++) {
      const idx = startIndex + i;
      if (idx < total && idx !== warmTarget) targets.push(idx);
    }
    for (const idx of targets) {
      if (!stillIdle()) return;
      const page = reader.activePages[idx];
      const itemRef = page?.itemRef as MangaPageItem | undefined;
      if (!itemRef) continue;
      const url = itemRef.url || await ensurePageUrlLoaded(itemRef, { priority: 'low' });
      if (!stillIdle()) return;
      if (url) await predecodeImageUrl(url);
    }
  }, delay);
}

watch(() => props.opening, opening => {
  if (!opening && initialized) {
    reader.touchProgress();
    scheduleIdlePreload();
  }
});

// ---- 统一指针手势：移动越过阈值后，即使回到原位也不再当成点击 ----
const drag: {
  active: boolean;
  pointerId: number | null;
  startX: number;
  startY: number;
  startTime: number;
  dx: number;
  dy: number;
  slop: number;
  axis: 'x' | 'y' | null;
  maxDistance: number;
  bounds: DOMRect | null;
  style: string;
  mobile: boolean;
} = {
  active: false,
  pointerId: null,
  startX: 0,
  startY: 0,
  startTime: 0,
  dx: 0,
  dy: 0,
  slop: 0,
  axis: null,
  maxDistance: 0,
  bounds: null,
  style: 'none',
  mobile: false
};
const dragTargets: Partial<Record<'forward' | 'backward', number | null>> = {};
const pointerSamples: { x: number; time: number }[] = [];
let pressedLink: HTMLAnchorElement | null = null;
let lastPointerType: string | null = null;
let allowMouseClick = false;
let suppressMouseClick = false;

function activeStageEl() {
  return stageEls[reader.activeBufferSlot];
}

// 拖拽阻尼：前半段跟手，超出后明显变沉，避免整页被拖出屏幕
function dampedOffset(dx: number) {
  const limit = (window.innerWidth || 375) * 0.22;
  const sign = dx < 0 ? -1 : 1;
  const abs = Math.abs(dx);
  if (abs <= limit) return dx * 0.55;
  return sign * (limit * 0.55 + (abs - limit) * 0.12);
}

function resetStageTransform() {
  const el = activeStageEl();
  if (el) el.style.transform = 'translate3d(0, 0, 0)';
}

function isBoundaryDrag() {
  if (drag.style === 'curl' && gesturePreview) return false;
  return drag.dx !== 0 && reader.isAtPagedBoundary((drag.dx < 0) !== reader.isNavigationInverted());
}

function turnFromCanvas(zone: 'left' | 'right', originY: number) {
  clearTtsHoverPreview();
  closeTtsContextMenu();
  const index = reader.currentIndex;
  turnOriginY = originY;
  if (zone === 'left') reader.onLeftButtonClick();
  else reader.onRightButtonClick();
  if (reader.currentIndex === index) {
    turnOriginY = null;
    if (gesturePreview) cancelGestureTurn();
  } else if (tts.isActive && tts.bookId === reader.currentBook?.id && !tts.followPaused) {
    tts.setFollowPaused(true);
  }
}

let previewLongPressTimer: ReturnType<typeof setTimeout> | null = null;

function currentPreviewGesture(pointerType: string) {
  return resolvePreviewGesture({ mangaBook: !!isManga.value, pointerType, isAndroid });
}

function clearPreviewLongPress() {
  if (previewLongPressTimer !== null) {
    clearTimeout(previewLongPressTimer);
    previewLongPressTimer = null;
  }
}

function findPreviewTargetAt(x: number, y: number, bounds: DOMRect) {
  const target = readerImageAtPoint(activeStageEl(), x, y);
  if (!target || !shouldOpenPreviewOnTap(target, x, y, bounds)) return null;
  return target;
}

function tryOpenImagePreview(x: number, y: number, bounds: DOMRect) {
  const target = findPreviewTargetAt(x, y, bounds);
  if (!target) return false;
  ui.openImagePreview(target);
  return true;
}

function schedulePreviewLongPress(e: PointerEvent) {
  clearPreviewLongPress();
  if (currentPreviewGesture(e.pointerType) !== 'long-press') return;
  const bounds = drag.bounds;
  if (!bounds || !findPreviewTargetAt(e.clientX, e.clientY, bounds)) return;
  const pointerId = e.pointerId;
  const startX = e.clientX;
  const startY = e.clientY;
  previewLongPressTimer = setTimeout(() => {
    previewLongPressTimer = null;
    if (!drag.active || drag.pointerId !== pointerId) return;
    if (drag.axis !== null || drag.maxDistance >= PREVIEW_LONG_PRESS_SLOP) return;
    const target = findPreviewTargetAt(startX, startY, bounds);
    if (!target) return;
    // 先结束本次按压，随后的 pointerup 不再触发翻页或工具栏切换
    endPointer();
    ui.openImagePreview(target);
  }, PREVIEW_LONG_PRESS_MS);
}

function setGestureCursor(cursor: string) {
  const el = gestureEl.value;
  if (el && el.style.cursor !== cursor) el.style.cursor = cursor;
}

function updateHoverCursor(e: PointerEvent) {
  if (e.pointerType !== 'mouse' || e.buttons) return;
  if (!reader.currentBook || reader.openingBook || pendingRender || ui.readerDrawerOpen || ui.imagePreview) {
    clearTtsHoverPreview();
    setGestureCursor('');
    return;
  }
  if (isTtsDirectJumpActive() && !activePaperTurn && !gesturePreview && !renderBusy && !ttsMenu.value.open) {
    if (ttsHoverClientRects.length > 0 && isPointInHoverRects(e.clientX, e.clientY, ttsHoverClientRects, 1.5)) {
      return;
    }
    scheduleTtsHoverProbe(e.clientX, e.clientY);
    return;
  }
  clearTtsHoverPreview();
  const bounds = gestureEl.value?.getBoundingClientRect();
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
    setGestureCursor('');
    return;
  }
  const target = readerImageAtPoint(activeStageEl(), e.clientX, e.clientY);
  setGestureCursor(target && shouldOpenPreviewOnTap(target, e.clientX, e.clientY, bounds) ? 'zoom-in' : '');
}

function onPointerLeave() {
  clearTtsHoverPreview();
  setGestureCursor('');
}

function onPointerDown(e: PointerEvent) {
  if (e.pointerType !== 'mouse' || e.button !== 0) {
    clearTtsHoverPreview();
  }
  if (e.pointerType === 'mouse' && e.button === 0) {
    e.preventDefault();
    window.getSelection?.()?.removeAllRanges?.();
  }
  if (!reader.currentBook || reader.openingBook || pendingRender || ui.readerDrawerOpen || document.querySelector('dialog[open]')) return;
  if (e.isPrimary === false) {
    const firstPointer = drag.active && drag.pointerId !== null
      ? { id: drag.pointerId, x: drag.startX + drag.dx, y: drag.startY + drag.dy }
      : null;
    onPointerCancel(undefined);
    if (isAndroid && e.pointerType === 'touch' && firstPointer) {
      const target = readerImageAtPoint(activeStageEl(), e.clientX, e.clientY);
      if (target) {
        ui.openImagePreview({
          ...target,
          openingPointers: [firstPointer, { id: e.pointerId, x: e.clientX, y: e.clientY }]
        });
      }
    }
    return;
  }
  if (drag.active || (e.pointerType === 'mouse' && e.button !== 0)) return;
  lastPointerType = e.pointerType;
  allowMouseClick = false;
  suppressMouseClick = false;
  if (
    activePaperTurn
    || gesturePreview
    || settlingCover
    || finishBufferFade
    || reader.activeTransitionAnims.length > 0
    || loadingIndicatorTimer !== null
    || gestureLoadingTimer !== null
  ) {
    stopPaperTurn();
  }
  pressedLink = (reader.currentBook?.format === 'epub' || reader.currentBook?.format === 'chm')
    ? epubLinkAtPoint(activeStageEl(), e.clientX, e.clientY)
    : null;
  cancelIdlePreload();
  drag.active = true;
  drag.pointerId = e.pointerId;
  drag.startX = e.clientX;
  drag.startY = e.clientY;
  drag.startTime = Date.now();
  drag.bounds = gestureEl.value!.getBoundingClientRect();
  drag.style = prefersReducedMotion() ? 'none' : theme.transitionStyle;
  drag.mobile = mobileCover();
  dragTargets.forward = undefined;
  dragTargets.backward = undefined;
  pointerSamples.length = 0;
  samplePointer(e);
  drag.dx = 0;
  drag.dy = 0;
  drag.slop = 0;
  drag.axis = null;
  drag.maxDistance = 0;
  if (gestureEl.value) {
    try { gestureEl.value.setPointerCapture(e.pointerId); } catch (err) {}
  }
  schedulePreviewLongPress(e);
}

function samplePointer(event: PointerEvent) {
  if (drag.style !== 'curl' && (!isSlideLike(drag.style) || !drag.mobile)) return;
  const coalesced = event.getCoalescedEvents?.() ?? [];
  for (const point of coalesced.length ? coalesced : [event]) {
    if (point.clientX !== pointerSamples[pointerSamples.length - 1]?.x) {
      pointerSamples.push({ x: point.clientX, time: point.timeStamp });
    }
  }
  const latest = pointerSamples[pointerSamples.length - 1];
  while (latest && (pointerSamples.length > 8 || latest.time - pointerSamples[0]!.time > 64)) {
    pointerSamples.shift();
  }
}

function pointerVelocity(event: PointerEvent) {
  const latest = pointerSamples[pointerSamples.length - 1];
  const oldest = pointerSamples[0];
  if (!latest || !oldest || latest === oldest || event.timeStamp - latest.time > 64) return 0;
  return (latest.x - oldest.x) / Math.max(8, latest.time - oldest.time);
}

function endPointer() {
  clearPreviewLongPress();
  const id = drag.pointerId;
  drag.active = false;
  drag.pointerId = null;
  if (id !== null && gestureEl.value?.hasPointerCapture?.(id)) gestureEl.value.releasePointerCapture(id);
}

function onPointerMove(e: PointerEvent) {
  if (!drag.active) {
    updateHoverCursor(e);
    return;
  }
  if (e.pointerId !== drag.pointerId) return;
  if (ui.readerDrawerOpen) { onPointerCancel(e); return; }
  samplePointer(e);
  drag.dx = e.clientX - drag.startX;
  drag.dy = e.clientY - drag.startY;
  const absX = Math.abs(drag.dx);
  const absY = Math.abs(drag.dy);
  drag.maxDistance = Math.max(drag.maxDistance, absX, absY);
  if (previewLongPressTimer !== null && drag.maxDistance >= PREVIEW_LONG_PRESS_SLOP) clearPreviewLongPress();
  if (isSlideLike(drag.style)) {
    if (!drag.axis && absX >= 7 && absX > absY) {
      drag.axis = 'x';
      drag.slop = 7;
    }
  } else if (drag.style === 'curl') {
    if (!drag.axis && (absX >= 10 || absY >= 10)) {
      if (absX >= 10 && absX >= absY * 0.75) {
        drag.axis = 'x';
        drag.slop = 10;
      } else if (absY >= 10) {
        drag.axis = 'y';
      }
    }
  } else if (!drag.axis && (absX > 8 || absY > 8)) {
    drag.axis = absX >= absY ? 'x' : 'y';
  }
  // 手指起始方向常有竖向抖动：非卷页模式在横向位移明显占优时改判为横向手势；卷页锁死侧边手势避免竖拖误触发。
  if (drag.style !== 'curl' && drag.axis === 'y' && absX > 16 && absX > absY * 1.4) {
    drag.axis = 'x';
  }
  // 安卓端不按时间自动隐藏：检测到正文滑动即收起顶栏和底栏
  if (isAndroid && ui.readerChromeVisible && (drag.axis !== null || drag.maxDistance >= 8)) {
    ui.hideChrome();
  }
  if (drag.axis === 'x') {
    clearTtsHoverPreview();
    clearTtsActiveHighlight(true);
    if (isBoundaryDrag()) {
      if (gesturePreview) stopPaperTurn();
      resetStageTransform();
      return;
    }
    if (!prepareGestureTurn()) {
      if (gesturePreview) stopPaperTurn();
      const el = activeStageEl();
      if (el) el.style.transform = `translate3d(${dampedOffset(drag.dx)}px, 0, 0)`;
    }
  }
}

function onPointerUp(e: PointerEvent) {
  if (!drag.active || e.pointerId !== drag.pointerId) return;
  onPointerMove(e);
  if (!drag.active) return;
  endPointer();

  const dx = drag.dx;
  const dy = drag.dy;
  const dt = Math.max(1, Date.now() - drag.startTime);
  const bounds = drag.bounds!;
  let result = classifyReaderGesture({ dx, dy, duration: dt, maxDistance: drag.maxDistance, width: bounds.width, x: e.clientX - bounds.left });
  const velocity = pointerVelocity(e);
  if (isSlideLike(drag.style) && drag.axis === 'x') {
    if (drag.mobile) {
      result = shouldCommitCoverSlide(dx, velocity, bounds.width)
        ? { type: 'swipe', zone: dx > 0 ? 'left' : 'right' }
        : { type: 'cancel', zone: null };
    } else if (result.type === 'tap') {
      result = { type: 'cancel', zone: null };
    }
  } else if (drag.style === 'curl' && drag.axis === 'x') {
    const lockedForward = gesturePreview
      ? gesturePreview.forward
      : (dx < 0) !== reader.isNavigationInverted();
    const inverted = reader.isNavigationInverted();
    const dirSign = lockedForward !== inverted ? -1 : 1;
    const signedDx = slideDragOffset(dx) * dirSign;
    const signedVx = velocity * dirSign;
    result = shouldCommitCurlTurn(signedDx, signedVx, bounds.width)
      ? { type: 'swipe', zone: dirSign > 0 ? 'left' : 'right' }
      : { type: 'cancel', zone: null };
  }
  const el = activeStageEl();

  if (result.type === 'swipe' || result.type === 'tap') {
    if (!gesturePreview?.controller) resetStageTransform();
    if (gesturePreview) gesturePreview.velocity = velocity;
    // 鼠标点击由原生 click 事件处理，避免 pointerup 的严格手势阈值吞掉普通点击。
    // 鼠标拖拽仍在这里翻页，并拦截浏览器随后合成的 click，防止重复翻页。
    if (e.pointerType === 'mouse' && result.type === 'tap') {
      allowMouseClick = true;
      return;
    }
    if (e.pointerType === 'mouse') suppressMouseClick = true;
    if (result.type === 'tap' && activateLink(e.clientX, e.clientY)) {
      if (isAndroid && ui.readerChromeVisible) ui.hideChrome();
      return;
    }
    if (result.type === 'tap' && currentPreviewGesture(e.pointerType) === 'tap' && tryOpenImagePreview(e.clientX, e.clientY, bounds)) return;
    const isTouchTap = result.type === 'tap' && e.pointerType !== 'mouse';
    if (isTouchTap) {
      const now = Date.now();
      const isDoubleTap = now - lastTouchTap.time <= 340
        && Math.hypot(e.clientX - lastTouchTap.x, e.clientY - lastTouchTap.y) <= 28;
      if (isDoubleTap) {
        const shouldRestoreChrome = lastTouchTap.toggledChrome;
        lastTouchTap = { time: 0, x: 0, y: 0, toggledChrome: false };
        if (tryStartTtsAtPoint(e.clientX, e.clientY)) {
          if (shouldRestoreChrome) ui.toggleChrome();
          return;
        }
      }
    }
    if (result.zone === 'left' || result.zone === 'right') {
      if (isTouchTap) lastTouchTap = { time: 0, x: 0, y: 0, toggledChrome: false };
      if (isAndroid && ui.readerChromeVisible) ui.hideChrome();
      turnFromCanvas(result.zone, drag.startY - bounds.top);
    } else {
      if (isTouchTap) lastTouchTap = { time: Date.now(), x: e.clientX, y: e.clientY, toggledChrome: true };
      turnOriginY = null;
      logRuntimeOperation('切换阅读工具栏');
      ui.toggleChrome();
    }
    return;
  }
  if (gesturePreview) {
    if (e.pointerType === 'mouse') suppressMouseClick = true;
    cancelGestureTurn(velocity);
    return;
  }
  // 长按未移动不翻页；拖动不足距离时回弹，且不补发点击。
  if (drag.axis === 'x' && dx && !isBoundaryDrag() && el && el.animate && !prefersReducedMotion()) {
    if (e.pointerType === 'mouse') suppressMouseClick = true;
    el.style.transform = 'translate3d(0, 0, 0)';
    const bounce = el.animate(
      [
        { transform: `translate3d(${dampedOffset(dx)}px, 0, 0)` },
        { transform: 'translate3d(0, 0, 0)' }
      ],
      { duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
    );
    reader.activeTransitionAnims = [bounce];
    bounce.onfinish = () => {
      if (reader.activeTransitionAnims[0] === bounce) {
        reader.activeTransitionAnims = [];
      }
      if (!isManga.value) scheduleTtsActiveHighlightSync(false);
    };
  } else {
    if (e.pointerType === 'mouse') suppressMouseClick = true;
    resetStageTransform();
    if (!isManga.value) scheduleTtsActiveHighlightSync(false);
  }
}

function openContentLink(link: HTMLAnchorElement, point?: { x: number; y: number }) {
  const chapterIndex = Number(link.closest('[data-chapter-index]')?.getAttribute('data-chapter-index'));
  const href = link.getAttribute('href') || '';
  if (typeof reader.tryOpenFootnotePreview !== 'function') {
    void reader.followEpubLink(href, chapterIndex);
    return;
  }
  const result = reader.tryOpenFootnotePreview(link, chapterIndex, point);
  if (result && typeof (result as PromiseLike<boolean>).then === 'function') {
    void (result as PromiseLike<boolean>).then(opened => {
      if (!opened) void reader.followEpubLink(href, chapterIndex);
    });
    return;
  }
  if (!result) void reader.followEpubLink(href, chapterIndex);
}

function onContentLink(event: MouseEvent) {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const link = (path.find((node): node is HTMLAnchorElement => node instanceof Element && node.matches('a[href]'))
    || (event.target as Element)?.closest<HTMLAnchorElement>('a[href]')) ?? null;
  if (!link) return;
  event.preventDefault();
  event.stopPropagation();
  if (reader.currentBook?.format !== 'epub' && reader.currentBook?.format !== 'chm') return;
  void openContentLink(link, { x: event.clientX, y: event.clientY });
}

function activateLink(x: number, y: number) {
  const link = pressedLink;
  pressedLink = null;
  if (!link || link !== epubLinkAtPoint(activeStageEl(), x, y)) return false;
  void openContentLink(link, { x, y });
  return true;
}

function onClick(e: MouseEvent) {
  if (suppressMouseClick) {
    suppressMouseClick = false;
    allowMouseClick = false;
    lastPointerType = null;
    return;
  }
  if (lastPointerType !== 'mouse' || !allowMouseClick || e.detail === 0 || !reader.currentBook || reader.openingBook || ui.readerDrawerOpen) return;
  allowMouseClick = false;
  lastPointerType = null;
  if (activateLink(e.clientX, e.clientY)) return;
  const bounds = gestureEl.value?.getBoundingClientRect();
  if (!bounds || bounds.width <= 0) return;
  const previewGesture = currentPreviewGesture('mouse');
  if (previewGesture === 'tap' && tryOpenImagePreview(e.clientX, e.clientY, bounds)) return;
  const now = Date.now();
  const isDoubleClick = e.detail >= 2
    || (now - lastMouseTap.time <= 360 && Math.hypot(e.clientX - lastMouseTap.x, e.clientY - lastMouseTap.y) <= 24);
  if (isDoubleClick) {
    const shouldRestoreChrome = lastMouseTap.toggledChrome && now - lastMouseTap.time <= 360;
    lastMouseTap = { time: 0, x: 0, y: 0, toggledChrome: false };
    if (previewGesture === 'double-click' && tryOpenImagePreview(e.clientX, e.clientY, bounds)) {
      if (shouldRestoreChrome) ui.toggleChrome();
      return;
    }
    if (tryStartTtsAtPoint(e.clientX, e.clientY)) {
      if (shouldRestoreChrome) ui.toggleChrome();
      return;
    }
  }
  const zone = classifyReaderGesture({ dx: 0, dy: 0, duration: 0, width: bounds.width, x: e.clientX - bounds.left }).zone;
  if (zone === 'left' || zone === 'right') {
    lastMouseTap = { time: 0, x: 0, y: 0, toggledChrome: false };
    turnFromCanvas(zone, e.clientY - bounds.top);
  } else {
    lastMouseTap = { time: now, x: e.clientX, y: e.clientY, toggledChrome: true };
    turnOriginY = null;
    logRuntimeOperation('切换阅读工具栏');
    ui.toggleChrome();
  }
}

function onPointerCancel(event?: PointerEvent) {
  if (event?.pointerId !== undefined && event.pointerId !== drag.pointerId) return;
  if (!drag.active) return;
  endPointer();
  allowMouseClick = false;
  suppressMouseClick = true;
  if (gesturePreview) cancelGestureTurn();
  else {
    resetStageTransform();
    if (!isManga.value) scheduleTtsActiveHighlightSync(false);
  }
}

onMounted(() => {
  stageResizeObserver = new ResizeObserver(() => {
    clearTtsHoverPreview();
    onPointerCancel();
    stopPaperTurn();
    invalidateSnapshots();
    applyReaderGeometry();
    if (!isManga.value) {
      reader.handleViewportChange();
      scheduleTtsActiveHighlightSync(true);
    }
  });
  if (pageStage.value) stageResizeObserver!.observe(pageStage.value);
  window.addEventListener('blur', onPointerCancel as EventListener);
  reader.renderFn = requestReaderRender;
  reader.remapRenderedSpread = remapRenderedSpread;
  reader.isPageTurnBusy = () => drag.active || renderBusy || queuedTurns.length > 0
    || gesturePreview !== null || activePaperTurn !== null || reader.activeTransitionAnims.length > 0;
  watch(
    () => [
      reader.layoutConfig.spread,
      reader.layoutConfig.pageMargin,
      reader.layoutConfig.fontSize,
      reader.layoutConfig.fontFamily,
      reader.layoutConfig.latinFontFamily,
      reader.layoutConfig.lineHeight,
      reader.layoutConfig.verticalText,
      reader.layoutConfig.followBookLayout,
      isCompact.value
    ],
    () => {
      clearTtsHoverPreview();
      invalidateSnapshots();
      applyReaderGeometry();
      if (!isManga.value) scheduleTtsActiveHighlightSync(true);
    }
  );
  watch(
    () => [
      theme.themeColor,
      theme.readerSurfaceMode,
      theme.surfaceMode,
      theme.effectiveSurfaceMode,
      reader.layoutConfig.direction,
      theme.pureBlackMode,
      props.background,
      reader.layoutConfig.spread
    ],
    invalidateSnapshots
  );
  watch(() => [theme.transitionStyle, reader.layoutConfig.direction, reader.layoutConfig.spread, ui.readerDrawerOpen, ui.imagePreview], () => {
    clearTtsHoverPreview();
    onPointerCancel();
    stopPaperTurn();
  });
  watch(() => reader.layoutConfig.imageEnhance, () => {
    if (!IMAGE_ENHANCE_ENABLED) return;
    syncSlotEnhancement(reader.activeBufferSlot, 'high');
  });
  watch(
    () => [tts.isActive, tts.bookId, tts.chapterIndex, tts.currentText, tts.followPaused],
    () => {
      clearTtsHoverPreview();
      invalidateSnapshots();
      void nextTick(() => {
        syncFollowPausedWithCurrentSpread();
        followTtsInPaginatedView();
        scheduleTtsActiveHighlightSync(false);
      });
    }
  );
  watch(
    () => reader.currentIndex,
    () => {
      clearTtsHoverPreview();
      syncFollowPausedWithCurrentSpread();
    }
  );
  applyReaderGeometry();
  // store 动作可能在组件挂载前就已完成分页，这里自检后直接首渲染
  if (reader.activePages.length > 0) {
    void runReaderRender('none');
  }
});

onBeforeUnmount(() => {
  clearTtsHoverPreview();
  clearTtsActiveHighlight(true);
  enhanceGeneration++;
  reader.renderToken++;
  renderRunId++;
  renderBusy = false;
  clearQueuedTurn();
  pendingRender = 0;
  endPointer();
  stopPaperTurn();
  cancelIdlePreload();
  invalidateSnapshots();
  disposeWebGLCurlRenderer(pageStage.value);
  predecodedImages.clear();
  stageResizeObserver?.disconnect();
  window.removeEventListener('blur', onPointerCancel as EventListener);
  reader.renderFn = null;
  reader.remapRenderedSpread = null;
  reader.isPageTurnBusy = null;
  cancelBufferAnimations();
  const el = activeStageEl();
  if (el) el.style.transform = 'translate3d(0, 0, 0)';
});
</script>
