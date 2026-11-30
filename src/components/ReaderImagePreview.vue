<template>
  <div
    v-if="active"
    ref="rootRef"
    class="reader-image-preview"
    role="dialog"
    aria-modal="true"
    :aria-label="t('图片预览')"
    tabindex="-1"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
    @lostpointercapture="onPointerCancel"
    @keydown.esc.stop.prevent="closeWithSpring()"
  >
    <div ref="backdropRef" class="reader-image-preview-backdrop" aria-hidden="true"></div>
    <div ref="stageRef" class="reader-image-preview-stage">
      <img
        ref="imgRef"
        :src="active.src"
        :alt="active.alt || ''"
        class="reader-image-preview-img"
        draggable="false"
        @load="onImageLoad"
      />
    </div>
    <button
      type="button"
      class="reader-image-preview-close"
      :class="{ 'is-hidden': !chromeVisible }"
      :inert="!chromeVisible"
      :aria-label="t('关闭图片预览')"
      @pointerdown.stop
      @click.stop="closeWithSpring()"
    >
      <MdIcon name="close" :size="22" />
    </button>
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · iOS 风格全屏图片预览（安卓阅读页）
   ----------------------------------------------------------------------------
   - 打开：从阅读画布原图位置与尺寸以物理弹簧无缝飞入居中，背景纯黑渐显；
   - 缩放：双指以两指中点为锚点跟手缩放（1x–4x，带橡皮筋越界）与双击放大/还原；
   - 关闭：原比例下滑 1:1 跟手位移并按比例缩小，背景透明露出阅读页，松手带速度
     飞回原图矩形；或点关闭按钮 / 安卓返回键平滑退回原图。
   - 全程在 rAF 内直写 DOM transform / opacity，不触发 Vue 响应式重渲染。
   ========================================================================== */

import { nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useUiStore } from '../stores/ui.ts';
import { useThemeStore } from '../stores/theme.ts';
import { useI18n } from '../composables/useI18n.ts';
import { applyAndroidSystemBars } from '../services/androidSystemBars.ts';
import { makeAxis, prefersReducedMotion, runSpring, snapAxes } from '../services/spring.ts';
import {
  clampPreviewPan,
  computeFittedRect,
  computeSourceTransform,
  rubberBandRange,
  shouldDismissImagePreview,
  type PreviewRect,
  type ReaderImagePreviewTarget
} from '../services/readerImagePreview.ts';
import MdIcon from './MdIcon.vue';

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_MS = 280;
const DOUBLE_TAP_DIST = 28;
const PINCH_DISMISS_SCALE = 0.72;

const ui = useUiStore();
const theme = useThemeStore();
const { t } = useI18n();

const active = shallowRef<ReaderImagePreviewTarget | null>(null);
const chromeVisible = ref(true);
const rootRef = shallowRef<HTMLElement | null>(null);
const backdropRef = shallowRef<HTMLElement | null>(null);
const stageRef = shallowRef<HTMLElement | null>(null);
const imgRef = shallowRef<HTMLImageElement | null>(null);

let hiddenSourceEl: HTMLElement | null = null;
let stopSpring: (() => void) | null = null;
let closing = false;
let systemBarsOverridden = false;
let fitted: PreviewRect = { left: 0, top: 0, width: 1, height: 1 };

// 物理弹簧状态轴：位置、缩放、背景不透明度、拖拽圆角进度
const axTx = makeAxis(0, 340, 0.9);
const axTy = makeAxis(0, 340, 0.9);
const axScale = makeAxis(1, 340, 0.9);
const axBackdrop = makeAxis(0, 340, 0.95);
const axDragChrome = makeAxis(0, 460, 1);
const allAxes = [axTx, axTy, axScale, axBackdrop, axDragChrome];

// 多点触控追踪
const pointers = new Map<number, { x: number; y: number }>();
let mode: 'idle' | 'pan' | 'dismiss' | 'pinch' = 'idle';
let panStartX = 0;
let panStartY = 0;
let panBaseTx = 0;
let panBaseTy = 0;
let lastMoveX = 0;
let lastMoveY = 0;
let lastMoveT = 0;
let velX = 0;
let velY = 0;
let movedDistance = 0;
let pinchStartDist = 1;
let pinchStartScale = 1;
let pinchBaseTx = 0;
let pinchBaseTy = 0;
let lastTapTime = 0;
let lastTapX = 0;
let lastTapY = 0;
let tapTimer: ReturnType<typeof setTimeout> | null = null;

function cancelSpring() {
  stopSpring?.();
  stopSpring = null;
}

function restoreSourceVisibility() {
  if (hiddenSourceEl) {
    hiddenSourceEl.style.visibility = '';
    hiddenSourceEl = null;
  }
}

function hideSourceElement(el: HTMLElement | null) {
  restoreSourceVisibility();
  if (el && el.isConnected) {
    hiddenSourceEl = el;
    el.style.visibility = 'hidden';
  }
}

function setPreviewSystemBars(darkBackdrop: boolean) {
  if (darkBackdrop) {
    systemBarsOverridden = true;
    void applyAndroidSystemBars(true);
  } else if (systemBarsOverridden) {
    systemBarsOverridden = false;
    const readerDark = theme.readerSurfaceMode === 'settings' && theme.effectiveSurfaceMode === 'dark';
    void applyAndroidSystemBars(readerDark);
  }
}

function viewportSize() {
  return {
    w: window.innerWidth || document.documentElement.clientWidth || 375,
    h: window.innerHeight || document.documentElement.clientHeight || 667
  };
}

function updateFittedRect() {
  const item = active.value;
  if (!item) return;
  const { w, h } = viewportSize();
  const img = imgRef.value;
  const nw = (img && img.naturalWidth > 0 ? img.naturalWidth : item.naturalWidth) || 1;
  const nh = (img && img.naturalHeight > 0 ? img.naturalHeight : item.naturalHeight) || 1;
  fitted = computeFittedRect(w, h, nw, nh);
  if (img) {
    img.style.width = `${fitted.width}px`;
    img.style.height = `${fitted.height}px`;
  }
}

function readSourceRect(el: HTMLElement | null): PreviewRect | null {
  if (!el || !el.isConnected) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width < 4 || rect.height < 4) return null;
  const { w, h } = viewportSize();
  if (rect.right <= 0 || rect.left >= w || rect.bottom <= 0 || rect.top >= h) return null;
  // object-fit: contain 的图片盒可能包含留白，按原图比例还原真实画面矩形以实现像素级无缝落位。
  if (el instanceof HTMLImageElement && el.naturalWidth > 0 && el.naturalHeight > 0) {
    const inner = computeFittedRect(rect.width, rect.height, el.naturalWidth, el.naturalHeight);
    return {
      left: rect.left + inner.left,
      top: rect.top + inner.top,
      width: inner.width,
      height: inner.height
    };
  }
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function paint() {
  const stage = stageRef.value;
  const backdrop = backdropRef.value;
  const img = imgRef.value;
  const backdropOpacity = Math.max(0, Math.min(1, axBackdrop.pos));
  if (stage) {
    stage.style.transform = `translate3d(${axTx.pos.toFixed(2)}px, ${axTy.pos.toFixed(2)}px, 0) scale(${axScale.pos.toFixed(4)})`;
  }
  if (backdrop) {
    backdrop.style.opacity = String(backdropOpacity);
  }
  if (img) {
    const dragChrome = Math.max(0, Math.min(1, axDragChrome.pos));
    const radius = dragChrome * 14;
    if (radius > 0.2) {
      img.style.borderRadius = `${radius.toFixed(1)}px`;
    } else if (img.style.borderRadius) {
      img.style.borderRadius = '';
    }
  }
}

function previewAxesSettled() {
  return Math.abs(axTx.pos - axTx.target) < 0.5 && Math.abs(axTx.vel) < 10
    && Math.abs(axTy.pos - axTy.target) < 0.5 && Math.abs(axTy.vel) < 10
    && Math.abs(axScale.pos - axScale.target) < 0.002 && Math.abs(axScale.vel) < 0.05
    && Math.abs(axBackdrop.pos - axBackdrop.target) < 0.008 && Math.abs(axBackdrop.vel) < 0.08
    && Math.abs(axDragChrome.pos - axDragChrome.target) < 0.01 && Math.abs(axDragChrome.vel) < 0.1;
}

function animateTo(
  targets: { tx: number; ty: number; scale: number; backdrop: number; dragChrome?: number },
  options: { stiffness?: number; damping?: number; fadeStiffness?: number; done?: () => void } = {}
) {
  cancelSpring();
  axTx.target = targets.tx;
  axTy.target = targets.ty;
  axScale.target = targets.scale;
  axBackdrop.target = targets.backdrop;
  axDragChrome.target = targets.dragChrome ?? 0;
  const stiffness = options.stiffness ?? 360;
  const fadeStiffness = options.fadeStiffness ?? stiffness;
  const damping = options.damping ?? 0.9;
  axTx.stiffness = stiffness; axTx.dampingRatio = damping;
  axTy.stiffness = stiffness; axTy.dampingRatio = damping;
  axScale.stiffness = stiffness; axScale.dampingRatio = damping;
  axBackdrop.stiffness = fadeStiffness; axBackdrop.dampingRatio = 1;
  axDragChrome.stiffness = fadeStiffness; axDragChrome.dampingRatio = 1;
  if (prefersReducedMotion()) {
    snapAxes(allAxes);
    paint();
    options.done?.();
    return;
  }
  stopSpring = runSpring(allAxes, paint, () => {
    stopSpring = null;
    options.done?.();
  }, { stopWhen: previewAxesSettled });
}

function openPreview(item: ReaderImagePreviewTarget) {
  cancelSpring();
  if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
  pointers.clear();
  lastTapTime = 0;
  mode = 'idle';
  closing = false;
  active.value = item;
  chromeVisible.value = true;
  setPreviewSystemBars(true);

  void nextTick(() => {
    if (active.value !== item || closing) return;
    updateFittedRect();
    const sourceRect = readSourceRect(item.sourceEl);
    hideSourceElement(item.sourceEl);
    if (sourceRect && !item.openingPointers && !prefersReducedMotion()) {
      const from = computeSourceTransform(sourceRect, fitted);
      axTx.pos = from.tx; axTx.vel = 0;
      axTy.pos = from.ty; axTy.vel = 0;
      axScale.pos = from.scale; axScale.vel = 0;
      axBackdrop.pos = 0; axBackdrop.vel = 0;
      axDragChrome.pos = 0; axDragChrome.vel = 0;
      paint();
      animateTo({ tx: 0, ty: 0, scale: 1, backdrop: 1, dragChrome: 0 }, { stiffness: 380, damping: 0.92 });
    } else {
      axTx.target = 0; axTy.target = 0; axScale.target = 1; axBackdrop.target = 1; axDragChrome.target = 0;
      snapAxes(allAxes);
      paint();
    }
    const root = rootRef.value;
    if (root && item.openingPointers) {
      for (const pointer of item.openingPointers) {
        try {
          root.setPointerCapture(pointer.id);
          if (root.hasPointerCapture(pointer.id)) pointers.set(pointer.id, { x: pointer.x, y: pointer.y });
        } catch {}
      }
      if (pointers.size === 2) initPinch();
      else pointers.clear();
    }
    rootRef.value?.focus({ preventScroll: true });
  });
}

function resetPreview() {
  cancelSpring();
  if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
  restoreSourceVisibility();
  setPreviewSystemBars(false);
  pointers.clear();
  mode = 'idle';
  closing = false;
  active.value = null;
}

function finishClose() {
  resetPreview();
  ui.clearImagePreview();
}

function clampVelocity(v: number) {
  return Math.max(-1800, Math.min(1800, v));
}

function closeWithSpring(initialVx = 0, initialVy = 0) {
  if (!active.value || closing) return;
  closing = true;
  chromeVisible.value = false;
  setPreviewSystemBars(false);
  if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }

  const sourceRect = readSourceRect(active.value.sourceEl);
  if (!sourceRect || prefersReducedMotion()) {
    if (prefersReducedMotion()) {
      finishClose();
      return;
    }
    axTx.vel = clampVelocity(initialVx);
    axTy.vel = clampVelocity(initialVy);
    animateTo(
      { tx: axTx.pos, ty: axTy.pos + 80, scale: Math.min(axScale.pos, 0.82), backdrop: 0, dragChrome: 0 },
      { stiffness: 460, damping: 1, fadeStiffness: 580, done: finishClose }
    );
    return;
  }

  const dest = computeSourceTransform(sourceRect, fitted);
  axTx.vel = clampVelocity(initialVx);
  axTy.vel = clampVelocity(initialVy);
  animateTo(
    { tx: dest.tx, ty: dest.ty, scale: dest.scale, backdrop: 0, dragChrome: 0 },
    { stiffness: 460, damping: 1, fadeStiffness: 580, done: finishClose }
  );
}

function onImageLoad() {
  if (!active.value || closing) return;
  updateFittedRect();
  paint();
}

function initPinch() {
  const [p1, p2] = Array.from(pointers.values());
  if (!p1 || !p2) return;
  cancelSpring();
  mode = 'pinch';
  chromeVisible.value = false;
  pinchStartDist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
  pinchStartScale = axScale.pos;
  pinchBaseTx = axTx.pos;
  pinchBaseTy = axTy.pos;
}

function onPointerDown(event: PointerEvent) {
  if (closing || !active.value) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  event.preventDefault();
  cancelSpring();
  try { rootRef.value?.setPointerCapture(event.pointerId); } catch {}
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

  if (pointers.size === 1) {
    mode = 'idle';
    panStartX = event.clientX;
    panStartY = event.clientY;
    lastMoveX = event.clientX;
    lastMoveY = event.clientY;
    lastMoveT = performance.now();
    velX = 0;
    velY = 0;
    movedDistance = 0;
    panBaseTx = axTx.pos;
    panBaseTy = axTy.pos;
  } else if (pointers.size === 2) {
    initPinch();
  }
}

function onPointerMove(event: PointerEvent) {
  if (closing || !pointers.has(event.pointerId)) return;
  event.preventDefault();
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

  if (pointers.size >= 2) {
    if (mode !== 'pinch') initPinch();
    const [p1, p2] = Array.from(pointers.values());
    const { w, h } = viewportSize();
    const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
    const rawScale = pinchStartScale * (dist / pinchStartDist);
    // 捏合允许轻度橡皮筋越界（0.65x ~ 5x），缩放过程不随两指中点漂移，松手弹簧回弹。
    const nextScale = rawScale < MIN_SCALE
      ? MIN_SCALE - (0.35 * (MIN_SCALE - rawScale)) / (MIN_SCALE - rawScale + 0.35)
      : rawScale > MAX_SCALE
        ? MAX_SCALE + (1.0 * (rawScale - MAX_SCALE)) / (rawScale - MAX_SCALE + 1.0)
        : rawScale;
    const clamped = clampPreviewPan(pinchBaseTx, pinchBaseTy, nextScale, fitted.width, fitted.height, w, h);

    axScale.pos = nextScale;
    axTx.pos = clamped.tx;
    axTy.pos = clamped.ty;
    axBackdrop.pos = nextScale < MIN_SCALE ? Math.max(0.25, nextScale) : 1;
    paint();
    return;
  }

  // 双指缩放松开一指后的残留移动不平移图片，等双指完全抬起后回弹定格。
  if (mode === 'pinch') return;

  const dx = event.clientX - panStartX;
  const dy = event.clientY - panStartY;
  movedDistance = Math.max(movedDistance, Math.hypot(dx, dy));
  const now = performance.now();
  const dt = Math.max(1, now - lastMoveT);
  velX = velX * 0.6 + ((event.clientX - lastMoveX) / dt) * 0.4;
  velY = velY * 0.6 + ((event.clientY - lastMoveY) / dt) * 0.4;
  lastMoveX = event.clientX;
  lastMoveY = event.clientY;
  lastMoveT = now;

  if (mode === 'idle' && movedDistance >= 6) {
    if (axScale.pos > MIN_SCALE + 0.02) {
      mode = 'pan';
      chromeVisible.value = false;
    } else if (dy > 0 && dy >= Math.abs(dx) * 0.7) {
      mode = 'dismiss';
      chromeVisible.value = false;
    }
  }

  if (mode === 'dismiss') {
    const { h } = viewportSize();
    const down = Math.max(0, dy);
    const progress = Math.min(1, down / (h * 0.48));
    axTx.pos = dx;
    axTy.pos = dy;
    axScale.pos = 1 - progress * 0.36;
    axBackdrop.pos = Math.max(0, 1 - progress * 1.15);
    axDragChrome.pos = Math.min(1, progress * 1.35);
    paint();
    return;
  }

  if (mode === 'pan') {
    const { w, h } = viewportSize();
    const bounds = clampPreviewPan(panBaseTx + dx, panBaseTy + dy, axScale.pos, fitted.width, fitted.height, w, h);
    axTx.pos = bounds.maxX > 0 ? rubberBandRange(panBaseTx + dx, -bounds.maxX, bounds.maxX, 72) : 0;
    axTy.pos = bounds.maxY > 0 ? rubberBandRange(panBaseTy + dy, -bounds.maxY, bounds.maxY, 72) : 0;
    paint();
  }
}

function handleTap(clientX: number, clientY: number) {
  const now = performance.now();
  const isDoubleTap = lastTapTime > 0
    && now - lastTapTime <= DOUBLE_TAP_MS
    && Math.hypot(clientX - lastTapX, clientY - lastTapY) <= DOUBLE_TAP_DIST;

  if (isDoubleTap) {
    lastTapTime = 0;
    if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
    if (axScale.pos > MIN_SCALE + 0.05) {
      chromeVisible.value = true;
      animateTo({ tx: 0, ty: 0, scale: 1, backdrop: 1 }, { stiffness: 360, damping: 0.9 });
    } else {
      chromeVisible.value = false;
      animateTo({ tx: 0, ty: 0, scale: DOUBLE_TAP_SCALE, backdrop: 1 }, { stiffness: 360, damping: 0.9 });
    }
    return;
  }

  lastTapTime = now;
  lastTapX = clientX;
  lastTapY = clientY;
  if (tapTimer) clearTimeout(tapTimer);
  tapTimer = setTimeout(() => {
    tapTimer = null;
    if (!closing && active.value && mode === 'idle') chromeVisible.value = !chromeVisible.value;
  }, DOUBLE_TAP_MS);
}

function settleAfterPointerUp(event: PointerEvent) {
  const { w, h } = viewportSize();

  if (mode === 'dismiss') {
    const dy = event.clientY - panStartY;
    mode = 'idle';
    if (shouldDismissImagePreview(dy, velY, h)) {
      closeWithSpring(velX * 1000, velY * 1000);
      return;
    }
    chromeVisible.value = true;
    animateTo({ tx: 0, ty: 0, scale: 1, backdrop: 1, dragChrome: 0 }, {
      stiffness: 380,
      damping: 0.9
    });
    return;
  }

  if (mode === 'pinch') {
    mode = 'idle';
    if (axScale.pos < PINCH_DISMISS_SCALE) {
      closeWithSpring();
      return;
    }
    const targetScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, axScale.pos));
    const clamped = clampPreviewPan(axTx.pos, axTy.pos, targetScale, fitted.width, fitted.height, w, h);
    chromeVisible.value = targetScale <= MIN_SCALE + 0.02;
    animateTo({ tx: clamped.tx, ty: clamped.ty, scale: targetScale, backdrop: 1 }, { stiffness: 360, damping: 0.9 });
    return;
  }

  if (mode === 'pan') {
    mode = 'idle';
    const clamped = clampPreviewPan(
      axTx.pos + velX * 110,
      axTy.pos + velY * 110,
      axScale.pos,
      fitted.width,
      fitted.height,
      w,
      h
    );
    axTx.vel = clamped.maxX > 0 ? velX * 700 : 0;
    axTy.vel = clamped.maxY > 0 ? velY * 700 : 0;
    animateTo({ tx: clamped.tx, ty: clamped.ty, scale: axScale.pos, backdrop: 1 }, { stiffness: 300, damping: 0.94 });
    return;
  }

  if (movedDistance < 8) {
    handleTap(event.clientX, event.clientY);
  }
}

function onPointerUp(event: PointerEvent) {
  if (!pointers.has(event.pointerId)) return;
  pointers.delete(event.pointerId);
  try {
    if (rootRef.value?.hasPointerCapture(event.pointerId)) rootRef.value.releasePointerCapture(event.pointerId);
  } catch {}
  if (closing) return;

  if (pointers.size === 1) {
    // 双指松开一根时保持缩放锁定态，等另一指抬起后统一回弹，避免位移晃动。
    velX = 0;
    velY = 0;
    movedDistance = 0;
    return;
  }

  if (pointers.size === 0) {
    settleAfterPointerUp(event);
  }
}

function onPointerCancel(event: PointerEvent) {
  if (!pointers.has(event.pointerId)) return;
  pointers.delete(event.pointerId);
  if (pointers.size === 0 && !closing && active.value) {
    mode = 'idle';
    const { w, h } = viewportSize();
    const targetScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, axScale.pos));
    const clamped = clampPreviewPan(axTx.pos, axTy.pos, targetScale, fitted.width, fitted.height, w, h);
    animateTo({ tx: clamped.tx, ty: clamped.ty, scale: targetScale, backdrop: 1 }, { stiffness: 360, damping: 0.9 });
  }
}

function onWindowResize() {
  if (!active.value || closing) return;
  updateFittedRect();
  const { w, h } = viewportSize();
  const clamped = clampPreviewPan(axTx.pos, axTy.pos, axScale.pos, fitted.width, fitted.height, w, h);
  axTx.pos = clamped.tx;
  axTy.pos = clamped.ty;
  paint();
}

watch(
  () => ui.imagePreview,
  next => {
    if (next) {
      openPreview(next);
    } else if (active.value) {
      resetPreview();
    }
  },
  { immediate: true }
);

watch(() => ui.imagePreviewClosing, value => { if (value) closeWithSpring(); });

window.addEventListener('resize', onWindowResize);

onBeforeUnmount(() => {
  window.removeEventListener('resize', onWindowResize);
  if (tapTimer) clearTimeout(tapTimer);
  cancelSpring();
  restoreSourceVisibility();
  setPreviewSystemBars(false);
});
</script>

<style scoped>
.reader-image-preview {
  position: fixed;
  inset: 0;
  z-index: 55;
  display: grid;
  place-items: center;
  overflow: hidden;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  outline: none;
}

.reader-image-preview-backdrop {
  position: absolute;
  inset: 0;
  background: var(--md-shadow-color);
  opacity: 0;
  will-change: opacity;
}

.reader-image-preview-stage {
  position: relative;
  z-index: 1;
  display: grid;
  place-items: center;
  transform-origin: center center;
  will-change: transform;
  pointer-events: none;
}

.reader-image-preview-img {
  display: block;
  object-fit: contain;
  pointer-events: none;
  -webkit-user-drag: none;
}

.reader-image-preview-close {
  position: absolute;
  top: calc(env(safe-area-inset-top, 0px) + 14px);
  left: 16px;
  z-index: 2;
  display: grid;
  width: 44px;
  height: 44px;
  place-items: center;
  border: 0;
  border-radius: 50%;
  background: color-mix(in oklab, var(--md-surface-high) 76%, transparent);
  color: var(--md-on-surface);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  transition: opacity 180ms var(--md-ease-emphasized), transform 180ms var(--md-ease-emphasized);
}

.reader-image-preview-close.is-hidden {
  opacity: 0;
  pointer-events: none;
}

.reader-image-preview-close:active {
  transform: scale(0.92);
}

@media (prefers-reduced-motion: reduce) {
  .reader-image-preview-close {
    transition: none;
  }
}
</style>
