<template>
  <!-- Reader Fullscreen Modal · 沉浸式：工具栏浮在画布上，默认自动隐藏 -->
  <div
    class="reader-dismiss-layer reader-surface fixed inset-0 z-50 flex flex-col"
    :style="reader.currentBook && !hiddenUnderDetail ? undefined : { display: 'none' }"
    :data-reader-mode="theme.readerSurfaceMode"
    :inert="opening || ui.readerBookDetailOpen"
    @pointerdown.passive="reader.noteReadingActivity()"
    @pointermove.passive="reader.noteReadingActivity()"
    @wheel.passive="reader.noteReadingActivity()"
    @keydown.passive="reader.noteReadingActivity()"
    @touchstart.passive="reader.noteReadingActivity()"
  >
    <div ref="clipEl" class="reader-morph-clip">
      <div class="reader-morph-surround" aria-hidden="true"></div>
      <div ref="surfaceEl" class="reader-morph-surface transition-colors duration-200" aria-hidden="true">
        <Transition name="custom-background-fade">
          <div v-if="background && reader.layoutConfig.direction === 'vertical'" :key="background.assetId" class="custom-background" :style="background.style"></div>
        </Transition>
      </div>
      <div ref="contentEl" class="reader-morph-content flex flex-col">
        <div
          v-if="isCompact && !!reader.currentBook && !nativePredictiveBackSupported"
          class="reader-back-edge"
          aria-hidden="true"
          @pointerdown="onBackPointerDown"
          @pointermove="onBackPointerMove"
          @pointerup="onBackPointerUp"
          @pointercancel="onBackPointerCancel"
          @lostpointercapture="onBackPointerLostCapture"
        ></div>

    <div
      ref="viewportRef"
      class="relative flex-1 min-h-0 overflow-hidden"
      @pointermove="onViewportPointerMove"
      @pointerleave="arrowZoneActive = false"
      @pointerdown="onTouchStart"
      @pointerup="onTouchEnd"
      @pointercancel="cancelVerticalGesture"
      @lostpointercapture="cancelVerticalGesture"
      @touchstart.passive="onWebtoonTouchStart"
      @touchmove.passive="onWebtoonTouchMove"
      @touchend.passive="resetWebtoonTouch"
      @touchcancel.passive="resetWebtoonTouch"
    >
      <template v-if="reader.currentBook">
        <div
          class="reader-stage-shell"
          :class="{ 'is-chrome-visible': readerChromeVisible, 'is-arrows-visible': arrowsVisible, 'is-obscured': ui.readerDrawerOpen }"
          :inert="ui.readerDrawerOpen"
        >
          <WebtoonView
            :has-background="!!background"
            v-if="reader.layoutConfig.direction === 'vertical'"
            :key="'webtoon-' + reader.currentBook?.id"
            :opening="opening"
            @first-frame="onFirstFrame"
          />
          <template v-else>
            <PaginatedView
              :background="background"
              :key="'paginated-' + reader.currentBook?.type + '-' + reader.currentBook?.id"
              :opening="opening"
              @first-frame="onFirstFrame"
              @page-shown="setContrastPage"
            />
            <!-- 翻页箭头随顶栏或鼠标进入翻页热区显隐；RTL 下同步对调边界态与提示 -->
            <button
              v-if="!opening"
              type="button"
              class="reader-page-arrow is-prev"
              :class="{ 'is-dim': leftArrowDim }"
              :inert="!arrowsVisible"
              :aria-disabled="leftArrowDim"
              :aria-label="leftArrowInverted ? t('下一页') : t('上一页')"
              @click="!leftArrowDim && reader.onLeftButtonClick()"
            >
              <MdIcon name="chevron_left" />
            </button>
            <button
              v-if="!opening"
              type="button"
              class="reader-page-arrow is-next"
              :class="{ 'is-dim': rightArrowDim }"
              :inert="!arrowsVisible"
              :aria-disabled="rightArrowDim"
              :aria-label="leftArrowInverted ? t('上一页') : t('下一页')"
              @click="!rightArrowDim && reader.onRightButtonClick()"
            >
              <MdIcon name="chevron_right" />
            </button>
          </template>

        </div>
      </template>

      <Transition
        :enter-active-class="topBarMorphing ? 'md-reader-bar-morph-enter-active' : 'md-reader-bar-enter-active'"
        :enter-from-class="topBarMorphing ? 'md-reader-bar-morph-enter-from' : '-translate-y-2 scale-[0.985] opacity-0'"
        :enter-to-class="topBarMorphing ? 'md-reader-bar-morph-enter-to' : 'translate-y-0 scale-100 opacity-100'"
        :leave-active-class="topBarMorphing ? 'md-reader-bar-morph-leave-active' : 'md-reader-bar-leave-active'"
        :leave-from-class="topBarMorphing ? 'md-reader-bar-morph-leave-from' : 'translate-y-0 scale-100 opacity-100'"
        :leave-to-class="topBarMorphing ? 'md-reader-bar-morph-leave-to' : '-translate-y-2 scale-[0.985] opacity-0'"
        @after-enter="onTopBarAfterEnter"
        @after-leave="ui.clearImagePreviewChromeMorph()"
      >
        <ReaderTopBar
          v-if="readerChromeVisible"
          @back="dismissWithPredictiveBack"
          @open-detail="emit('open-detail', $event)"
        />
      </Transition>

      <ReaderTocDrawer />
      <ReaderSettingsDrawer />
      <ReaderTtsDrawer />
      <ReaderFootnotePopover />
      <ReaderImagePreview />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 阅读器整屏遮罩
   ----------------------------------------------------------------------------
   画布铺满窗口，初次进入隐藏工具栏；点击画布或按 Esc 唤出顶栏和页脚。
   唤出后，顶栏 2.2 秒无操作淡出，也可由鼠标靠近上边缘再次唤出；
   触屏点中间区域切换顶栏，条漫模式轻点画布切换。
   设置与目录改为左右抽屉，不再占用顶栏。
   ========================================================================== */

import { computed, shallowRef, watch, onBeforeUnmount, type PropType } from 'vue';
import { classifyReaderGesture, readerTapZone } from '../services/readerGestures.ts';
import { toast } from '../services/toast.ts';
import { useReaderStore } from '../stores/reader.ts';
import { useUiStore } from '../stores/ui.ts';
import { useThemeStore } from '../stores/theme.ts';
import { useStatsStore } from '../stores/stats.ts';
import { useViewport } from '../composables/useViewport.ts';
import { useShortcuts } from '../composables/useShortcuts.ts';
import { useReaderBackDismiss } from '../composables/useReaderBackDismiss.ts';
import { useReaderChromeContrast } from '../composables/useReaderChromeContrast.ts';
import { useVolumeKeys } from '../composables/useVolumeKeys.ts';
import type { Book } from '../types.ts';
import MdIcon from './MdIcon.vue';
import ReaderTopBar from './ReaderTopBar.vue';
import ReaderTocDrawer from './ReaderTocDrawer.vue';
import { isAndroid } from '../services/platform.ts';
import { PREVIEW_LONG_PRESS_MS, PREVIEW_LONG_PRESS_SLOP, readerImageAtPoint, resolvePreviewGesture, shouldOpenPreviewOnTap } from '../services/readerImagePreview.ts';
import ReaderSettingsDrawer from './ReaderSettingsDrawer.vue';
import ReaderTtsDrawer from './ReaderTtsDrawer.vue';
import ReaderFootnotePopover from './ReaderFootnotePopover.vue';
import ReaderImagePreview from './ReaderImagePreview.vue';
import PaginatedView from './PaginatedView.vue';
import WebtoonView from './WebtoonView.vue';
import { useBackground } from '../composables/useBackground.ts';
import { bookShelfCategory } from '../services/shelfSections.ts';
import { useI18n } from '../composables/useI18n.ts';

const props = defineProps({
  opening: Boolean,
  hiddenUnderDetail: Boolean,
  nativePredictiveBackSupported: Boolean,
  resolveExitAnchor: Function as PropType<(bookId: string) => HTMLElement | null>,
  settleOpening: Function as PropType<() => boolean>
});
const emit = defineEmits<{
  'first-frame': [book: Book, ready: boolean, cover: HTMLImageElement | null];
  'cancel-opening': [];
  'open-detail': [trigger: HTMLElement | null];
}>();

function onFirstFrame(book: Book, ready: boolean, cover: HTMLImageElement | null = null) {
  if (ready) reader.startReadingTime(book);
  emit('first-frame', book, ready, cover);
}

const isOpening = () => props.opening;
const cancelOpening = () => emit('cancel-opening');
const { t } = useI18n();

const reader = useReaderStore();
const ui = useUiStore();
const theme = useThemeStore();
const statsStore = useStatsStore();

watch(
  () => statsStore.recentGoalAchievement?.achievedAt ?? null,
  achievedAt => {
    if (!achievedAt || !reader.currentBook || props.hiddenUnderDetail || props.opening) return;
    const achievement = statsStore.recentGoalAchievement;
    if (!achievement) return;
    const text = achievement.streakDays > 0
      ? t('今日阅读目标已达成 · 连续 {0} 天', { 0: achievement.streakDays })
      : t('今日阅读目标已达成');
    toast.success(text, {
      id: 'reader-daily-checkin',
      accent: 'primary',
      duration: 2500
    });
  }
);
const { background } = useBackground(() => {
  const book = reader.currentBook;
  const prefs = theme.readerBackground;
  if (!book || !prefs || (prefs.novelOnly && bookShelfCategory(book) !== 'novel')) return;
  return prefs;
}, () => theme.effectiveSurfaceMode === 'dark');
watch(() => Boolean(background.value && reader.currentBook), active => {
  document.documentElement.toggleAttribute('data-reader-background', active);
}, { immediate: true, flush: 'sync' });
const { isCompact } = useViewport();
const clipEl = shallowRef<HTMLElement | null>(null);
const surfaceEl = shallowRef<HTMLElement | null>(null);
const contentEl = shallowRef<HTMLElement | null>(null);
const viewportRef = shallowRef<HTMLElement | null>(null);
const { setContrastPage, updateChromeContrast } = useReaderChromeContrast(viewportRef, isOpening, surfaceEl);
const readerChromeVisible = computed(() => Boolean(reader.currentBook) && !props.opening && ui.readerChromeVisible);
const arrowZoneActive = shallowRef(false);
const arrowsVisible = computed(() =>
  Boolean(reader.currentBook)
  && !props.opening
  && !ui.readerDrawerOpen
  && !ui.imagePreview
  && !ui.readerBookDetailOpen
  && (ui.readerChromeVisible || arrowZoneActive.value)
);
const topBarMorphing = computed(() => ui.imagePreviewChromeMorph !== 'idle');
function onTopBarAfterEnter() {
  ui.clearImagePreviewChromeMorph();
  updateChromeContrast();
}
const coverSlide = () => (theme.transitionStyle === 'slide' || theme.transitionStyle === 'push') && reader.layoutConfig.direction !== 'vertical';
const leftArrowInverted = computed(() => reader.isNavigationInverted());
const leftArrowDim = computed(() => leftArrowInverted.value ? reader.atLastPage : reader.atFirstPage);
const rightArrowDim = computed(() => leftArrowInverted.value ? reader.atFirstPage : reader.atLastPage);

const {
  onPointerDown: onBackPointerDown,
  onPointerMove: onBackPointerMove,
  onPointerUp: onBackPointerUp,
  onPointerCancel: onBackPointerCancel,
  onPointerLostCapture: onBackPointerLostCapture,
  dismissWithPredictiveBack,
  dismissToAnchor,
  readerDismissing
} = useReaderBackDismiss(reader, ui, isOpening, cancelOpening, {
  getClipEl: () => clipEl.value,
  getSurfaceEl: () => surfaceEl.value,
  getContentEl: () => contentEl.value,
  resolveAnchorEl: bookId => props.resolveExitAnchor?.(bookId) ?? null,
  settleOpening: () => props.settleOpening?.() ?? false
});

// 桌面：鼠标贴近上边缘唤出顶栏；顶栏可见时，移动鼠标会重新计时
function onMouseMove(e: PointerEvent) {
  if (e.pointerType !== 'mouse' || e.buttons) return;
  if (!reader.currentBook || props.opening || ui.imagePreview || ui.readerBookDetailOpen || !ui.readerChromeEngaged) return;
  const nearEdge = e.clientY <= 88;
  if (nearEdge || ui.readerChromeVisible) ui.showChrome();
}

// 条漫保留原生纵向滚动，鼠标按住正文也可上下拖动，短点沿用四分区。
const tapInfo = { active: false, pointerId: null as number | null, x: 0, y: 0, lastX: 0, lastY: 0, t: 0, maxDistance: 0, scrollTop: 0 };
let previewLongPressTimer: ReturnType<typeof setTimeout> | null = null;
let lastMouseTap = { time: 0, x: 0, y: 0, toggledChrome: false };

const INTERACTIVE_SELECTOR = 'button, input, a, select, textarea, [role="dialog"]';

function currentPreviewGesture(pointerType: string) {
  return resolvePreviewGesture({ mangaBook: reader.currentBook?.type === 'manga', pointerType, isAndroid });
}

function clearPreviewLongPress() {
  if (previewLongPressTimer !== null) {
    clearTimeout(previewLongPressTimer);
    previewLongPressTimer = null;
  }
}

function findVerticalPreviewTarget(x: number, y: number) {
  const scroller = viewportRef.value?.querySelector<HTMLElement>('[data-reader-scroll]');
  const bounds = viewportRef.value?.getBoundingClientRect();
  if (!scroller || !bounds || bounds.width <= 0) return null;
  const target = readerImageAtPoint(scroller, x, y);
  if (!target || !shouldOpenPreviewOnTap(target, x, y, bounds, { vertical: true })) return null;
  return target;
}

function tryOpenVerticalImagePreview(x: number, y: number) {
  const target = findVerticalPreviewTarget(x, y);
  if (!target) return false;
  ui.openImagePreview(target);
  return true;
}

function schedulePreviewLongPress(e: PointerEvent) {
  clearPreviewLongPress();
  if (currentPreviewGesture(e.pointerType) !== 'long-press') return;
  if (!findVerticalPreviewTarget(e.clientX, e.clientY)) return;
  const pointerId = e.pointerId;
  const startX = e.clientX;
  const startY = e.clientY;
  const startScrollTop = tapInfo.scrollTop;
  previewLongPressTimer = setTimeout(() => {
    previewLongPressTimer = null;
    if (!tapInfo.active || tapInfo.pointerId !== pointerId) return;
    if (tapInfo.maxDistance >= PREVIEW_LONG_PRESS_SLOP) return;
    const scroller = viewportRef.value?.querySelector<HTMLElement>('[data-reader-scroll]');
    if (!scroller || Math.abs(scroller.scrollTop - startScrollTop) >= 6) return;
    const target = findVerticalPreviewTarget(startX, startY);
    if (!target) return;
    // 先结束本次按压，随后的 pointerup 不再触发翻页或工具栏切换
    tapInfo.active = false;
    ui.openImagePreview(target);
  }, PREVIEW_LONG_PRESS_MS);
}

function hasInteractiveTarget(event: Event): boolean {
  if (typeof event.composedPath === 'function') {
    for (const node of event.composedPath()) {
      const el = node as Element | null;
      if (el && typeof el.matches === 'function' && el.matches(INTERACTIVE_SELECTOR)) {
        return true;
      }
    }
  }
  return Boolean((event.target as HTMLElement | null)?.closest?.(INTERACTIVE_SELECTOR));
}

function onTouchStart(e: PointerEvent) {
  if (reader.layoutConfig.direction !== 'vertical') return;
  if (ui.readerDrawerOpen || props.opening || reader.openingBook) return;
  if (e.isPrimary === false) {
    clearPreviewLongPress();
    // 安卓条漫双指触控命中图片时直接进入图片预览，便于直接双指缩放。
    if (isAndroid && e.pointerType === 'touch' && tapInfo.active && tapInfo.pointerId !== null) {
      const target = readerImageAtPoint(viewportRef.value?.querySelector('[data-reader-scroll]'), e.clientX, e.clientY);
      if (target) {
        tapInfo.active = false;
        ui.openImagePreview({
          ...target,
          openingPointers: [
            { id: tapInfo.pointerId, x: tapInfo.lastX, y: tapInfo.lastY },
            { id: e.pointerId, x: e.clientX, y: e.clientY }
          ]
        });
      }
    }
    return;
  }
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (hasInteractiveTarget(e)) return;
  tapInfo.active = true;
  tapInfo.pointerId = e.pointerId;
  tapInfo.x = tapInfo.lastX = e.clientX;
  tapInfo.y = tapInfo.lastY = e.clientY;
  tapInfo.t = Date.now();
  tapInfo.maxDistance = 0;
  tapInfo.scrollTop = viewportRef.value!.querySelector('[data-reader-scroll]')?.scrollTop || 0;
  schedulePreviewLongPress(e);
}

// 安卓条漫/长卷滚动由原生 touch-pan-y 接管后会触发 pointercancel，这里补一层 passive touch 监听确保滑动必收起工具栏。
const webtoonTouch = { active: false, x: 0, y: 0 };

function onWebtoonTouchStart(e: TouchEvent) {
  if (!isAndroid || reader.layoutConfig.direction !== 'vertical') return;
  if (!ui.readerChromeVisible || ui.readerDrawerOpen || props.opening || reader.openingBook) return;
  if (e.touches.length !== 1) { webtoonTouch.active = false; return; }
  const target = e.target as HTMLElement | null;
  if (!target?.closest?.('[data-reader-scroll]') || hasInteractiveTarget(e)) return;
  webtoonTouch.active = true;
  webtoonTouch.x = e.touches[0]!.clientX;
  webtoonTouch.y = e.touches[0]!.clientY;
}

function onWebtoonTouchMove(e: TouchEvent) {
  if (!webtoonTouch.active || e.touches.length !== 1) return;
  if (!ui.readerChromeVisible || ui.readerDrawerOpen) { webtoonTouch.active = false; return; }
  const dx = e.touches[0]!.clientX - webtoonTouch.x;
  const dy = e.touches[0]!.clientY - webtoonTouch.y;
  if (Math.hypot(dx, dy) >= 8) {
    webtoonTouch.active = false;
    ui.hideChrome();
  }
}

function resetWebtoonTouch() { webtoonTouch.active = false; }

function updateWebtoonHoverCursor(e: PointerEvent) {
  if (reader.layoutConfig.direction !== 'vertical' || e.pointerType !== 'mouse' || e.buttons) return;
  const scrollEl = viewportRef.value?.querySelector<HTMLElement>('[data-reader-scroll]');
  if (!scrollEl) return;
  if (!reader.currentBook || props.opening || reader.openingBook || ui.readerDrawerOpen || ui.imagePreview) {
    if (scrollEl.style.cursor) scrollEl.style.cursor = '';
    return;
  }
  const bounds = viewportRef.value?.getBoundingClientRect();
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
  const target = readerImageAtPoint(scrollEl, e.clientX, e.clientY);
  const nextCursor = target && shouldOpenPreviewOnTap(target, e.clientX, e.clientY, bounds, { vertical: true }) ? 'zoom-in' : '';
  if (scrollEl.style.cursor !== nextCursor) scrollEl.style.cursor = nextCursor;
}

function updateArrowHotZone(e: PointerEvent) {
  if (e.pointerType !== 'mouse' || e.buttons) return;
  if (
    reader.layoutConfig.direction === 'vertical'
    || !reader.currentBook
    || props.opening
    || reader.openingBook
    || ui.readerDrawerOpen
    || ui.imagePreview
    || ui.readerBookDetailOpen
  ) {
    arrowZoneActive.value = false;
    return;
  }
  const bounds = viewportRef.value?.getBoundingClientRect();
  if (!bounds || bounds.width <= 0) {
    arrowZoneActive.value = false;
    return;
  }
  const zone = readerTapZone(e.clientX - bounds.left, bounds.width);
  arrowZoneActive.value = zone === 'left' || zone === 'right';
}

function onViewportPointerMove(e: PointerEvent) {
  onMouseMove(e);
  updateArrowHotZone(e);
  if (!tapInfo.active) {
    updateWebtoonHoverCursor(e);
    return;
  }
  if (tapInfo.pointerId !== e.pointerId) return;
  tapInfo.lastX = e.clientX;
  tapInfo.lastY = e.clientY;
  const dx = e.clientX - tapInfo.x;
  const dy = e.clientY - tapInfo.y;
  tapInfo.maxDistance = Math.max(tapInfo.maxDistance, Math.abs(dx), Math.abs(dy));
  if (previewLongPressTimer !== null && tapInfo.maxDistance >= PREVIEW_LONG_PRESS_SLOP) clearPreviewLongPress();
  if (isAndroid && ui.readerChromeVisible && tapInfo.maxDistance >= 8) {
    ui.hideChrome();
  }
  if (e.pointerType === 'mouse' && Math.abs(dy) >= 8 && Math.abs(dy) > Math.abs(dx)) {
    const root = viewportRef.value!.querySelector('[data-reader-scroll]');
    if (root) root.scrollTop = tapInfo.scrollTop - dy;
    e.preventDefault();
    try { viewportRef.value!.setPointerCapture(e.pointerId); } catch (err) {}
  }
}

function onTouchEnd(e: PointerEvent) {
  if (!tapInfo.active || tapInfo.pointerId !== e.pointerId) return;
  clearPreviewLongPress();
  tapInfo.active = false;
  const bounds = viewportRef.value!.getBoundingClientRect();
  const result = classifyReaderGesture({ dx: e.clientX - tapInfo.x, dy: e.clientY - tapInfo.y, duration: Date.now() - tapInfo.t, maxDistance: tapInfo.maxDistance, width: bounds.width, x: e.clientX - bounds.left });
  if (ui.readerDrawerOpen || result.type === 'cancel') return;
  const previewGesture = currentPreviewGesture(e.pointerType);
  if (result.type === 'tap') {
    if (previewGesture === 'tap') {
      const target = readerImageAtPoint(viewportRef.value?.querySelector('[data-reader-scroll]'), e.clientX, e.clientY);
      if (target && shouldOpenPreviewOnTap(target, e.clientX, e.clientY, bounds, { vertical: true })) {
        ui.openImagePreview(target);
        return;
      }
    } else if (previewGesture === 'double-click') {
      const now = Date.now();
      const isDoubleClick = now - lastMouseTap.time <= 360
        && Math.hypot(e.clientX - lastMouseTap.x, e.clientY - lastMouseTap.y) <= 24;
      if (isDoubleClick) {
        const shouldRestoreChrome = lastMouseTap.toggledChrome;
        lastMouseTap = { time: 0, x: 0, y: 0, toggledChrome: false };
        if (tryOpenVerticalImagePreview(e.clientX, e.clientY)) {
          if (shouldRestoreChrome) ui.toggleChrome();
          return;
        }
      }
    }
  }
  if (result.zone === 'left') {
    if (previewGesture === 'double-click') lastMouseTap = { time: 0, x: 0, y: 0, toggledChrome: false };
    if (isAndroid && ui.readerChromeVisible) ui.hideChrome();
    reader.onLeftButtonClick();
  } else if (result.zone === 'right') {
    if (previewGesture === 'double-click') lastMouseTap = { time: 0, x: 0, y: 0, toggledChrome: false };
    if (isAndroid && ui.readerChromeVisible) ui.hideChrome();
    reader.onRightButtonClick();
  } else {
    if (previewGesture === 'double-click') lastMouseTap = { time: Date.now(), x: e.clientX, y: e.clientY, toggledChrome: true };
    ui.toggleChrome();
  }
}

function cancelVerticalGesture() {
  clearPreviewLongPress();
  tapInfo.active = false;
}

// 阅读器隐藏 body 滚动前，记录页面滚动条宽度。部分 WebView 不支持
// scrollbar-gutter，若只隐藏滚动条，返回结束时书架会被突然挤窄。
function pageScrollsVertically() {
  const root = document.documentElement;
  return root.scrollHeight > root.clientHeight + 1 || window.scrollY > 0;
}

function measureScrollbarWidth() {
  // 用 fixed 探针直接量 fixed 元素实际可用的视口宽度；overlay 滚动条为 0
  return Math.max(0, Math.round(window.innerWidth - measureFixedViewportWidth()));
}

function measureFixedViewportWidth() {
  const probe = document.createElement('div');
  probe.style.cssText = [
    'position:fixed',
    'top:0',
    'right:0',
    'width:1px',
    'height:1px',
    'visibility:hidden',
    'pointer-events:none'
  ].join(';');
  document.body.appendChild(probe);
  const width = probe.getBoundingClientRect().right;
  probe.remove();
  return width;
}

function setReaderScrollLock(locked: boolean) {
  if (isAndroid) return;
  const html = document.documentElement;
  const isLocked = html.classList.contains('reader-scroll-locked');
  if (locked === isLocked) return;

  if (locked) {
    const scrollbarWidth = measureScrollbarWidth();
    // stable gutter 在书架不足一屏时也可能占宽，锁滚动前一并保留。
    if (scrollbarWidth > 0 || pageScrollsVertically()) {
      html.style.setProperty(
        '--homura-reader-scrollbar-width',
        `${scrollbarWidth}px`
      );
      html.classList.add('reader-scroll-reserved');
    }
    html.classList.add('reader-scroll-locked');
    // WKWebView 在滚动条隐藏后，scrollbar-gutter 可能与可见滚动条宽度不同。
    // 按锁定后的真实可用宽度修正 fixed 按钮，避免退出阅读器时横向跳动。
    const contentWidth = window.innerWidth - scrollbarWidth;
    html.style.setProperty(
      '--homura-reader-fab-offset',
      `${measureFixedViewportWidth() - contentWidth}px`
    );
    return;
  }

  html.classList.remove('reader-scroll-locked');
  html.classList.remove('reader-scroll-reserved');
  html.style.removeProperty('--homura-reader-scrollbar-width');
  html.style.removeProperty('--homura-reader-fab-offset');
}

// 确认退出或隐藏保活在详情页下方时即恢复书架标题栏，与退场动画同帧开始；取消返回手势仍保留阅读配色。
watch([() => !!reader.currentBook, readerDismissing, () => props.hiddenUnderDetail], ([active, dismissing, hidden]) => {
  theme.setReaderActive(active && !dismissing && !hidden);
}, { immediate: true, flush: 'sync' });

// 加载首帧即收起根滚动条，飞行落点与揭幕后的视口共用同一宽度。
watch([() => !!reader.currentBook, isOpening], ([active, opening]) => {
  setReaderScrollLock(active || opening);
});

watch(() => reader.currentBook?.id, id => {
  cancelVerticalGesture();
  arrowZoneActive.value = false;
  if (!id) toast.dismiss('reader-daily-checkin');
  document.documentElement.classList.toggle('reader-active', !!id);
  ui.resetReaderUi();
});

watch(() => reader.currentIndex, () => {
  if (ui.footnotePreview) ui.closeFootnotePreview();
});

onBeforeUnmount(() => {
  toast.dismiss('reader-daily-checkin');
  theme.setReaderActive(false);
  setReaderScrollLock(false);
  document.documentElement.classList.remove('reader-active');
  document.documentElement.removeAttribute('data-reader-background');
});

useShortcuts(reader, viewportRef, dismissWithPredictiveBack, isOpening, cancelOpening, coverSlide);
useVolumeKeys(reader, ui, isOpening);
defineExpose({ dismissToAnchor });
</script>
