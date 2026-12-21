<template>
  <div
    v-if="active"
    ref="rootRef"
    class="reader-image-preview"
    :class="{ 'is-zoomed': isZoomed, 'is-dragging': isDragging }"
    role="dialog"
    aria-modal="true"
    :aria-label="t('图片预览')"
    tabindex="-1"
    @wheel.stop.prevent="onWheel"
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
    <div
      class="reader-image-preview-edge-top"
      :class="{ 'is-hidden': !chromeVisible || !closeReady || closeLeaving }"
      aria-hidden="true"
    ></div>
    <div
      class="reader-image-preview-edge-bottom"
      :class="{ 'is-hidden': !chromeVisible || !closeReady || closeLeaving }"
      aria-hidden="true"
    ></div>
    <MdIconButton
      type="button"
      class="reader-image-preview-close"
      :class="{ 'is-entering': !closeReady && !closeLeaving, 'is-leaving': closeLeaving, 'is-hidden': !chromeVisible && !closeLeaving }"
      :inert="!chromeVisible || closeLeaving"
      :aria-label="t('关闭图片预览')"
      :title="t('关闭 (Esc)')"
      @pointerdown.stop
      @click.stop="closeWithSpring(0, 0, { revealTopBar: true })"
    >
      <MdIcon name="close" :size="19" />
    </MdIconButton>
    <div
      class="reader-image-preview-toolbar"
      :class="{ 'is-hidden': !chromeVisible || !closeReady || closeLeaving }"
      :inert="!chromeVisible || closeLeaving"
      role="toolbar"
      :aria-label="t('图片预览控制')"
      @pointerdown.stop
    >
      <button
        type="button"
        class="reader-image-preview-tool"
        :disabled="scalePercent <= 100"
        :aria-label="t('缩小')"
        :title="t('缩小 (-)')"
        @click="zoomByStep(-1)"
      >
        <MdIcon name="remove" :size="18" />
      </button>
      <button
        type="button"
        class="reader-image-preview-zoom-readout"
        :disabled="scalePercent === 100 && !isPanned"
        :aria-label="t('重置缩放')"
        :title="t('重置缩放 (0)')"
        @click="resetZoom()"
      >
        {{ scalePercent }}%
      </button>
      <button
        type="button"
        class="reader-image-preview-tool"
        :disabled="scalePercent >= 400"
        :aria-label="t('放大')"
        :title="t('放大 (+)')"
        @click="zoomByStep(1)"
      >
        <MdIcon name="add" :size="18" />
      </button>
      <span class="reader-image-preview-toolbar-divider" aria-hidden="true"></span>
      <button
        type="button"
        class="reader-image-preview-tool"
        :aria-label="t('顺时针旋转 90°')"
        :title="t('顺时针旋转 90° (R)')"
        @click="rotateClockwise()"
      >
        <svg class="reader-image-preview-rotate-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M15.55 5.55 11 1v3.07C7.06 4.56 4 7.92 4 12s3.05 7.44 7 7.93v-2.02c-2.84-.48-5-2.94-5-5.91s2.16-5.43 5-5.91V10l4.55-4.45zM19.93 11c-.17-1.39-.72-2.73-1.62-3.89l-1.42 1.42c.54.75.88 1.6 1.02 2.47h2.02zM13 17.9v2.02c1.39-.17 2.74-.71 3.9-1.61l-1.44-1.44c-.75.54-1.59.89-2.46 1.03zm3.89-2.42 1.42 1.41c.9-1.16 1.45-2.5 1.62-3.89h-2.02c-.14.87-.48 1.72-1.02 2.48z" />
        </svg>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 全平台全屏图片预览（iOS 风格 shared-element + 桌面交互）
   ----------------------------------------------------------------------------
   - 打开：从阅读画布原图位置与尺寸以物理弹簧无缝飞入居中，背景纯黑渐显；
   - 缩放：触屏双指捏合 / 鼠标滚轮 & 触控板捏合（指针锚点）/ 双击 1x↔2.5x /
     底部胶囊条与 +/-/0 快捷键（1x–4x，带橡皮筋越界）；
   - 旋转：底部旋转按钮或 R 键顺时针 90° 循环旋转，按旋转后宽高自动重算视口适配
     与平移边界，关闭时平滑复原回弹原图位置；
   - 关闭：原比例下滑跟手关闭、桌面单击黑色空白区关闭、右上角关闭按钮或 Esc。
   - 全程在 rAF 内直写 DOM transform / opacity，仅倍率整数变化时更新显示文本。
   ========================================================================== */

import { nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useUiStore } from '../stores/ui.ts';
import { useThemeStore } from '../stores/theme.ts';
import { useI18n } from '../composables/useI18n.ts';
import { isAndroid } from '../services/platform.ts';
import { makeAxis, prefersReducedMotion, runSpring, snapAxes } from '../services/spring.ts';
import {
  clampPreviewPan,
  computeFittedRect,
  computeRenderedImageRect,
  computeRotatedFit,
  computeSourceTransform,
  rubberBandRange,
  shouldDismissImagePreview,
  type PreviewRect,
  type ReaderImagePreviewTarget
} from '../services/readerImagePreview.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_MS = 280;
const DOUBLE_TAP_DIST = 28;
const PINCH_DISMISS_SCALE = 0.72;
const ZOOM_STEPS = [1, 1.25, 1.5, 2, 2.5, 3, 4] as const;

const ui = useUiStore();
const theme = useThemeStore();
const { t } = useI18n();

const active = shallowRef<ReaderImagePreviewTarget | null>(null);
const chromeVisible = ref(true);
const closeReady = ref(false);
const closeLeaving = ref(false);
const scalePercent = ref(100);
const isZoomed = ref(false);
const isDragging = ref(false);
const isPanned = ref(false);
const rootRef = shallowRef<HTMLElement | null>(null);
const backdropRef = shallowRef<HTMLElement | null>(null);
const stageRef = shallowRef<HTMLElement | null>(null);
const imgRef = shallowRef<HTMLImageElement | null>(null);

let hiddenSourceEl: HTMLElement | null = null;
let stopSpring: (() => void) | null = null;
let closing = false;
let rotationSteps = 0;
let fitted: PreviewRect = { left: 0, top: 0, width: 1, height: 1 };

// 物理弹簧状态轴：位置、用户缩放、旋转适配倍率、旋转角度、背景不透明度、拖拽圆角进度
const axTx = makeAxis(0, 340, 0.9);
const axTy = makeAxis(0, 340, 0.9);
const axScale = makeAxis(1, 340, 0.9);
const axFitScale = makeAxis(1, 360, 0.92);
const axRot = makeAxis(0, 360, 0.92);
const axBackdrop = makeAxis(0, 340, 0.95);
const axDragChrome = makeAxis(0, 460, 1);
const allAxes = [axTx, axTy, axScale, axFitScale, axRot, axBackdrop, axDragChrome];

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
let enterFrame = 0;

function cancelEnterFrame() {
  if (enterFrame) {
    cancelAnimationFrame(enterFrame);
    enterFrame = 0;
  }
}

function cancelSpring() {
  stopSpring?.();
  stopSpring = null;
}

function setTouchChrome(visible: boolean) {
  if (isAndroid) chromeVisible.value = visible;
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

function viewportSize() {
  return {
    w: window.innerWidth || document.documentElement.clientWidth || 375,
    h: window.innerHeight || document.documentElement.clientHeight || 667
  };
}

function naturalImageSize() {
  const item = active.value;
  const img = imgRef.value;
  return {
    nw: (img && img.naturalWidth > 0 ? img.naturalWidth : item?.naturalWidth) || 1,
    nh: (img && img.naturalHeight > 0 ? img.naturalHeight : item?.naturalHeight) || 1
  };
}

function effectiveFit() {
  const { w, h } = viewportSize();
  const { nw, nh } = naturalImageSize();
  return computeRotatedFit(w, h, nw, nh, fitted, rotationSteps);
}

function updateFittedRect() {
  const item = active.value;
  if (!item) return;
  const { w, h } = viewportSize();
  const { nw, nh } = naturalImageSize();
  fitted = computeFittedRect(w, h, nw, nh);
  const img = imgRef.value;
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
  // object-fit: contain 的图片盒可能包含留白，按原图比例与 object-position 还原真实画面矩形以实现像素级无缝落位。
  if (el instanceof HTMLImageElement && el.naturalWidth > 0 && el.naturalHeight > 0) {
    return computeRenderedImageRect(el, rect);
  }
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function paint() {
  const stage = stageRef.value;
  const backdrop = backdropRef.value;
  const img = imgRef.value;
  const backdropOpacity = Math.max(0, Math.min(1, axBackdrop.pos));
  const totalScale = Math.max(0.05, axScale.pos * axFitScale.pos);
  if (stage) {
    stage.style.transform = `translate3d(${axTx.pos.toFixed(2)}px, ${axTy.pos.toFixed(2)}px, 0) scale(${totalScale.toFixed(4)}) rotate(${axRot.pos.toFixed(2)}deg)`;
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
  if (!closing) {
    const pct = Math.min(400, Math.max(100, Math.round(axScale.pos * 100)));
    if (scalePercent.value !== pct) scalePercent.value = pct;
    const zoomed = axScale.pos > MIN_SCALE + 0.02;
    if (isZoomed.value !== zoomed) isZoomed.value = zoomed;
    const panned = Math.abs(axTx.pos) > 1 || Math.abs(axTy.pos) > 1;
    if (isPanned.value !== panned) isPanned.value = panned;
  }
}

function previewAxesSettled() {
  return Math.abs(axTx.pos - axTx.target) < 0.5 && Math.abs(axTx.vel) < 10
    && Math.abs(axTy.pos - axTy.target) < 0.5 && Math.abs(axTy.vel) < 10
    && Math.abs(axScale.pos - axScale.target) < 0.002 && Math.abs(axScale.vel) < 0.05
    && Math.abs(axFitScale.pos - axFitScale.target) < 0.002 && Math.abs(axFitScale.vel) < 0.05
    && Math.abs(axRot.pos - axRot.target) < 0.15 && Math.abs(axRot.vel) < 5
    && Math.abs(axBackdrop.pos - axBackdrop.target) < 0.008 && Math.abs(axBackdrop.vel) < 0.08
    && Math.abs(axDragChrome.pos - axDragChrome.target) < 0.01 && Math.abs(axDragChrome.vel) < 0.1;
}

function animateTo(
  targets: {
    tx: number;
    ty: number;
    scale: number;
    backdrop: number;
    fitScale?: number;
    rot?: number;
    dragChrome?: number;
  },
  options: { stiffness?: number; damping?: number; fadeStiffness?: number; done?: () => void } = {}
) {
  cancelSpring();
  axTx.target = targets.tx;
  axTy.target = targets.ty;
  axScale.target = targets.scale;
  axFitScale.target = targets.fitScale ?? axFitScale.target;
  axRot.target = targets.rot ?? axRot.target;
  axBackdrop.target = targets.backdrop;
  axDragChrome.target = targets.dragChrome ?? 0;
  const stiffness = options.stiffness ?? 360;
  const fadeStiffness = options.fadeStiffness ?? stiffness;
  const damping = options.damping ?? 0.9;
  axTx.stiffness = stiffness; axTx.dampingRatio = damping;
  axTy.stiffness = stiffness; axTy.dampingRatio = damping;
  axScale.stiffness = stiffness; axScale.dampingRatio = damping;
  axFitScale.stiffness = stiffness; axFitScale.dampingRatio = damping;
  axRot.stiffness = stiffness; axRot.dampingRatio = Math.min(1, damping + 0.02);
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
  cancelEnterFrame();
  if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
  pointers.clear();
  lastTapTime = 0;
  rotationSteps = 0;
  mode = 'idle';
  closing = false;
  closeLeaving.value = false;
  closeReady.value = prefersReducedMotion();
  isDragging.value = false;
  isZoomed.value = false;
  isPanned.value = false;
  scalePercent.value = 100;
  active.value = item;
  chromeVisible.value = true;
  theme.setReaderImagePreviewActive(true);

  void nextTick(() => {
    if (active.value !== item || closing) return;
    if (!closeReady.value) {
      enterFrame = requestAnimationFrame(() => {
        enterFrame = requestAnimationFrame(() => {
          enterFrame = 0;
          if (active.value === item && !closing) closeReady.value = true;
        });
      });
    }
    updateFittedRect();
    const sourceRect = readSourceRect(item.sourceEl);
    hideSourceElement(item.sourceEl);
    axFitScale.pos = 1; axFitScale.target = 1; axFitScale.vel = 0;
    axRot.pos = 0; axRot.target = 0; axRot.vel = 0;
    if (sourceRect && !item.openingPointers && !prefersReducedMotion()) {
      const from = computeSourceTransform(sourceRect, fitted);
      axTx.pos = from.tx; axTx.vel = 0;
      axTy.pos = from.ty; axTy.vel = 0;
      axScale.pos = from.scale; axScale.vel = 0;
      axBackdrop.pos = 0; axBackdrop.vel = 0;
      axDragChrome.pos = 0; axDragChrome.vel = 0;
      paint();
      animateTo(
        { tx: 0, ty: 0, scale: 1, fitScale: 1, rot: 0, backdrop: 1, dragChrome: 0 },
        { stiffness: 380, damping: 0.92 }
      );
    } else {
      axTx.target = 0; axTy.target = 0; axScale.target = 1;
      axFitScale.target = 1; axRot.target = 0;
      axBackdrop.target = 1; axDragChrome.target = 0;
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
  cancelEnterFrame();
  if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
  restoreSourceVisibility();
  theme.setReaderImagePreviewActive(false);
  pointers.clear();
  rotationSteps = 0;
  mode = 'idle';
  closing = false;
  closeReady.value = false;
  closeLeaving.value = false;
  isDragging.value = false;
  isZoomed.value = false;
  isPanned.value = false;
  scalePercent.value = 100;
  active.value = null;
}

function finishClose() {
  resetPreview();
  ui.clearImagePreview();
}

function clampVelocity(v: number) {
  return Math.max(-1800, Math.min(1800, v));
}

function closeWithSpring(initialVx = 0, initialVy = 0, options: { revealTopBar?: boolean } = {}) {
  if (!active.value || closing) return;
  closing = true;
  cancelEnterFrame();
  closeLeaving.value = true;
  isDragging.value = false;
  chromeVisible.value = false;
  if (options.revealTopBar) ui.revealChromeFromImagePreview();
  theme.setReaderImagePreviewActive(false);
  if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }

  const unwindRot = Math.round(axRot.pos / 360) * 360;
  const sourceRect = readSourceRect(active.value.sourceEl);
  if (!sourceRect || prefersReducedMotion()) {
    if (prefersReducedMotion()) {
      finishClose();
      return;
    }
    axTx.vel = clampVelocity(initialVx);
    axTy.vel = clampVelocity(initialVy);
    animateTo(
      {
        tx: axTx.pos,
        ty: axTy.pos + 80,
        scale: Math.min(axScale.pos, 0.82),
        fitScale: 1,
        rot: unwindRot,
        backdrop: 0,
        dragChrome: 0
      },
      { stiffness: 460, damping: 1, fadeStiffness: 580, done: finishClose }
    );
    return;
  }

  const dest = computeSourceTransform(sourceRect, fitted);
  axTx.vel = clampVelocity(initialVx);
  axTy.vel = clampVelocity(initialVy);
  animateTo(
    {
      tx: dest.tx,
      ty: dest.ty,
      scale: dest.scale,
      fitScale: 1,
      rot: unwindRot,
      backdrop: 0,
      dragChrome: 0
    },
    { stiffness: 460, damping: 1, fadeStiffness: 580, done: finishClose }
  );
}

function onImageLoad() {
  if (!active.value || closing) return;
  updateFittedRect();
  const eff = effectiveFit();
  axFitScale.pos = eff.fitScale;
  axFitScale.target = eff.fitScale;
  paint();
}

function zoomToScale(targetScale: number, anchorX?: number, anchorY?: number) {
  if (!active.value || closing) return;
  const { w, h } = viewportSize();
  const eff = effectiveFit();
  const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, targetScale));
  let nextTx = 0;
  let nextTy = 0;
  if (nextScale > MIN_SCALE + 0.01) {
    const oldScale = Math.max(MIN_SCALE, axScale.pos);
    const ratio = nextScale / oldScale;
    const px = anchorX !== undefined ? anchorX - w / 2 : 0;
    const py = anchorY !== undefined ? anchorY - h / 2 : 0;
    const rawTx = px - (px - axTx.pos) * ratio;
    const rawTy = py - (py - axTy.pos) * ratio;
    const clamped = clampPreviewPan(rawTx, rawTy, nextScale, eff.width, eff.height, w, h);
    nextTx = clamped.tx;
    nextTy = clamped.ty;
  }
  animateTo(
    { tx: nextTx, ty: nextTy, scale: nextScale, fitScale: eff.fitScale, rot: rotationSteps * 90, backdrop: 1 },
    { stiffness: 360, damping: 0.9 }
  );
}

function zoomByStep(direction: 1 | -1) {
  if (!active.value || closing) return;
  const current = axScale.target;
  if (direction > 0) {
    const next = ZOOM_STEPS.find(step => step > current + 0.03) ?? MAX_SCALE;
    zoomToScale(next);
  } else {
    const prev = [...ZOOM_STEPS].reverse().find(step => step < current - 0.03) ?? MIN_SCALE;
    zoomToScale(prev);
  }
}

function resetZoom() {
  if (!active.value || closing) return;
  const eff = effectiveFit();
  animateTo(
    { tx: 0, ty: 0, scale: 1, fitScale: eff.fitScale, rot: rotationSteps * 90, backdrop: 1 },
    { stiffness: 360, damping: 0.9 }
  );
}

function rotateClockwise() {
  if (!active.value || closing) return;
  rotationSteps += 1;
  const { w, h } = viewportSize();
  const eff = effectiveFit();
  const targetScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, axScale.target));
  const clamped = clampPreviewPan(axTx.pos, axTy.pos, targetScale, eff.width, eff.height, w, h);
  animateTo(
    {
      tx: clamped.tx,
      ty: clamped.ty,
      scale: targetScale,
      fitScale: eff.fitScale,
      rot: rotationSteps * 90,
      backdrop: 1
    },
    { stiffness: 360, damping: 0.92 }
  );
}

function onWheel(event: WheelEvent) {
  if (!active.value || closing) return;
  const deltaY = event.deltaMode === 1 ? event.deltaY * 32 : event.deltaMode === 2 ? event.deltaY * 320 : event.deltaY;
  if (!deltaY) return;
  const sensitivity = event.ctrlKey ? 0.01 : 0.0022;
  const factor = Math.exp(-deltaY * sensitivity);
  const oldScale = Math.max(MIN_SCALE, axScale.pos);
  const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, oldScale * factor));
  if (Math.abs(nextScale - oldScale) < 0.0005 && nextScale === MIN_SCALE && axTx.pos === 0 && axTy.pos === 0) return;

  cancelSpring();
  const { w, h } = viewportSize();
  const eff = effectiveFit();
  const ratio = nextScale / oldScale;
  const px = event.clientX - w / 2;
  const py = event.clientY - h / 2;
  const rawTx = nextScale <= MIN_SCALE + 0.001 ? 0 : px - (px - axTx.pos) * ratio;
  const rawTy = nextScale <= MIN_SCALE + 0.001 ? 0 : py - (py - axTy.pos) * ratio;
  const clamped = clampPreviewPan(rawTx, rawTy, nextScale, eff.width, eff.height, w, h);

  axScale.pos = axScale.target = nextScale;
  axScale.vel = 0;
  axTx.pos = axTx.target = clamped.tx;
  axTx.vel = 0;
  axTy.pos = axTy.target = clamped.ty;
  axTy.vel = 0;
  axFitScale.pos = axFitScale.target = eff.fitScale;
  axFitScale.vel = 0;
  axBackdrop.pos = axBackdrop.target = 1;
  axBackdrop.vel = 0;
  paint();
}

function initPinch() {
  const [p1, p2] = Array.from(pointers.values());
  if (!p1 || !p2) return;
  cancelSpring();
  mode = 'pinch';
  setTouchChrome(false);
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
    const eff = effectiveFit();
    const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
    const rawScale = pinchStartScale * (dist / pinchStartDist);
    // 捏合允许轻度橡皮筋越界（0.65x ~ 5x），缩放过程不随两指中点漂移，松手弹簧回弹。
    const nextScale = rawScale < MIN_SCALE
      ? MIN_SCALE - (0.35 * (MIN_SCALE - rawScale)) / (MIN_SCALE - rawScale + 0.35)
      : rawScale > MAX_SCALE
        ? MAX_SCALE + (1.0 * (rawScale - MAX_SCALE)) / (rawScale - MAX_SCALE + 1.0)
        : rawScale;
    const clamped = clampPreviewPan(pinchBaseTx, pinchBaseTy, nextScale, eff.width, eff.height, w, h);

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
      isDragging.value = true;
      setTouchChrome(false);
    } else if (dy > 0 && dy >= Math.abs(dx) * 0.7) {
      mode = 'dismiss';
      setTouchChrome(false);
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
    const eff = effectiveFit();
    const bounds = clampPreviewPan(panBaseTx + dx, panBaseTy + dy, axScale.pos, eff.width, eff.height, w, h);
    axTx.pos = bounds.maxX > 0 ? rubberBandRange(panBaseTx + dx, -bounds.maxX, bounds.maxX, 72) : 0;
    axTy.pos = bounds.maxY > 0 ? rubberBandRange(panBaseTy + dy, -bounds.maxY, bounds.maxY, 72) : 0;
    paint();
  }
}

function isPointInsideImage(clientX: number, clientY: number) {
  const rect = imgRef.value?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return true;
  return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
}

function handleTap(clientX: number, clientY: number, isMouse: boolean) {
  const now = performance.now();
  const isDoubleTap = lastTapTime > 0
    && now - lastTapTime <= DOUBLE_TAP_MS
    && Math.hypot(clientX - lastTapX, clientY - lastTapY) <= DOUBLE_TAP_DIST;

  if (isDoubleTap) {
    lastTapTime = 0;
    if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
    if (axScale.pos > MIN_SCALE + 0.05) {
      setTouchChrome(true);
      resetZoom();
    } else {
      setTouchChrome(false);
      zoomToScale(DOUBLE_TAP_SCALE, isMouse ? clientX : undefined, isMouse ? clientY : undefined);
    }
    return;
  }

  lastTapTime = now;
  lastTapX = clientX;
  lastTapY = clientY;
  if (isMouse) return;
  if (tapTimer) clearTimeout(tapTimer);
  tapTimer = setTimeout(() => {
    tapTimer = null;
    if (!closing && active.value && mode === 'idle') chromeVisible.value = !chromeVisible.value;
  }, DOUBLE_TAP_MS);
}

function settleAfterPointerUp(event: PointerEvent) {
  const { w, h } = viewportSize();
  const eff = effectiveFit();
  isDragging.value = false;

  if (mode === 'dismiss') {
    const dy = event.clientY - panStartY;
    mode = 'idle';
    if (shouldDismissImagePreview(dy, velY, h)) {
      closeWithSpring(velX * 1000, velY * 1000);
      return;
    }
    setTouchChrome(true);
    animateTo(
      { tx: 0, ty: 0, scale: 1, fitScale: eff.fitScale, rot: rotationSteps * 90, backdrop: 1, dragChrome: 0 },
      { stiffness: 380, damping: 0.9 }
    );
    return;
  }

  if (mode === 'pinch') {
    mode = 'idle';
    if (axScale.pos < PINCH_DISMISS_SCALE) {
      closeWithSpring();
      return;
    }
    const targetScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, axScale.pos));
    const clamped = clampPreviewPan(axTx.pos, axTy.pos, targetScale, eff.width, eff.height, w, h);
    setTouchChrome(targetScale <= MIN_SCALE + 0.02);
    animateTo(
      { tx: clamped.tx, ty: clamped.ty, scale: targetScale, fitScale: eff.fitScale, rot: rotationSteps * 90, backdrop: 1 },
      { stiffness: 360, damping: 0.9 }
    );
    return;
  }

  if (mode === 'pan') {
    mode = 'idle';
    const clamped = clampPreviewPan(
      axTx.pos + velX * 110,
      axTy.pos + velY * 110,
      axScale.pos,
      eff.width,
      eff.height,
      w,
      h
    );
    axTx.vel = clamped.maxX > 0 ? velX * 700 : 0;
    axTy.vel = clamped.maxY > 0 ? velY * 700 : 0;
    animateTo(
      { tx: clamped.tx, ty: clamped.ty, scale: axScale.pos, fitScale: eff.fitScale, rot: rotationSteps * 90, backdrop: 1 },
      { stiffness: 300, damping: 0.94 }
    );
    return;
  }

  if (movedDistance < 8) {
    if (event.pointerType === 'mouse' && !isPointInsideImage(event.clientX, event.clientY)) {
      closeWithSpring();
      return;
    }
    handleTap(event.clientX, event.clientY, event.pointerType === 'mouse');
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
    isDragging.value = false;
    const { w, h } = viewportSize();
    const eff = effectiveFit();
    const targetScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, axScale.pos));
    const clamped = clampPreviewPan(axTx.pos, axTy.pos, targetScale, eff.width, eff.height, w, h);
    animateTo(
      { tx: clamped.tx, ty: clamped.ty, scale: targetScale, fitScale: eff.fitScale, rot: rotationSteps * 90, backdrop: 1 },
      { stiffness: 360, damping: 0.9 }
    );
  }
}

function onWindowKeydown(event: KeyboardEvent) {
  if (!active.value || closing) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeWithSpring();
  } else if (event.key === '+' || event.key === '=') {
    event.preventDefault();
    zoomByStep(1);
  } else if (event.key === '-' || event.key === '_') {
    event.preventDefault();
    zoomByStep(-1);
  } else if (event.key === '0') {
    event.preventDefault();
    resetZoom();
  } else if (event.key === 'r' || event.key === 'R') {
    event.preventDefault();
    rotateClockwise();
  }
}

function onWindowResize() {
  if (!active.value || closing) return;
  updateFittedRect();
  const { w, h } = viewportSize();
  const eff = effectiveFit();
  axFitScale.pos = eff.fitScale;
  axFitScale.target = eff.fitScale;
  const clamped = clampPreviewPan(axTx.pos, axTy.pos, axScale.pos, eff.width, eff.height, w, h);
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
window.addEventListener('keydown', onWindowKeydown);

onBeforeUnmount(() => {
  window.removeEventListener('resize', onWindowResize);
  window.removeEventListener('keydown', onWindowKeydown);
  cancelEnterFrame();
  if (tapTimer) clearTimeout(tapTimer);
  cancelSpring();
  restoreSourceVisibility();
  theme.setReaderImagePreviewActive(false);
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

.reader-image-preview.is-zoomed {
  cursor: grab;
}

.reader-image-preview.is-dragging {
  cursor: grabbing;
}

.reader-image-preview-backdrop {
  position: absolute;
  inset: 0;
  background: color-mix(in oklab, var(--md-shadow-color) 82%, transparent);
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

.reader-image-preview-edge-top,
.reader-image-preview-edge-bottom {
  position: absolute;
  right: 0;
  left: 0;
  z-index: 2;
  pointer-events: none;
  transition: opacity 220ms var(--md-ease-emphasized);
}

.reader-image-preview-edge-top {
  top: 0;
  height: calc(max(var(--homura-safe-top, 0px), var(--homura-window-titlebar-inset, 0px)) + 72px);
  background: linear-gradient(
    to bottom,
    color-mix(in oklab, var(--md-shadow-color) 48%, transparent) 0%,
    color-mix(in oklab, var(--md-shadow-color) 18%, transparent) 52%,
    transparent 100%
  );
}

.reader-image-preview-edge-bottom {
  bottom: 0;
  height: calc(76px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  background: linear-gradient(
    to top,
    color-mix(in oklab, var(--md-shadow-color) 58%, transparent) 0%,
    color-mix(in oklab, var(--md-shadow-color) 24%, transparent) 54%,
    transparent 100%
  );
}

.reader-image-preview-edge-top.is-hidden,
.reader-image-preview-edge-bottom.is-hidden {
  opacity: 0;
}

.reader-image-preview-close {
  position: absolute;
  top: calc(max(var(--homura-safe-top, 0px), var(--homura-window-titlebar-inset, 0px)) + 4px);
  right: 20px;
  z-index: 3;
  display: grid;
  width: 36px;
  height: 36px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: color-mix(in oklab, var(--md-canvas-light) 92%, transparent);
  cursor: pointer;
  transform: rotate(0deg) scale(1);
  transition:
    opacity 220ms var(--md-ease-emphasized),
    transform 220ms var(--md-ease-emphasized),
    color var(--md-duration-short) var(--md-ease-emphasized);
}

.reader-image-preview-close .md3-icon {
  width: 19px;
  height: 19px;
  font-size: 19px;
}

.reader-image-preview-close.is-entering {
  opacity: 0;
  transform: rotate(-45deg) scale(0.65);
  pointer-events: none;
}

.reader-image-preview-close.is-leaving {
  opacity: 0;
  transform: rotate(45deg) scale(0.65);
  pointer-events: none;
}

.reader-image-preview-close.is-hidden {
  opacity: 0;
  pointer-events: none;
}

.reader-image-preview-close:focus-visible {
  outline: 2px solid color-mix(in oklab, var(--md-canvas-light) 80%, transparent);
  outline-offset: -2px;
}

@media (hover: hover) and (pointer: fine) {
  .reader-image-preview-close:hover:not(:disabled) {
    --icon-button-background: color-mix(in oklab, var(--md-canvas-light) 12%, transparent);
  }
}

.reader-image-preview-toolbar {
  position: absolute;
  bottom: calc(12px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  left: 50%;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 36px;
  padding: 0 2px;
  border-radius: 999px;
  background: transparent;
  color: color-mix(in oklab, var(--md-canvas-light) 92%, transparent);
  transform: translate3d(-50%, 0, 0);
  transition:
    opacity 220ms var(--md-ease-emphasized),
    transform 220ms var(--md-ease-emphasized);
}

.reader-image-preview-toolbar.is-hidden {
  opacity: 0;
  transform: translate3d(-50%, 4px, 0);
  pointer-events: none;
}

@media (max-width: 899px) {
  .reader-image-preview-close {
    right: 12px;
  }

  .reader-image-preview-toolbar {
    bottom: calc(10px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
}

.reader-image-preview-tool,
.reader-image-preview-zoom-readout {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  transition: background-color 140ms ease, opacity 140ms ease, transform 140ms ease;
}

.reader-image-preview-tool {
  width: 32px;
  padding: 0;
}

.reader-image-preview-zoom-readout {
  min-width: 48px;
  padding: 0 8px;
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}

@media (hover: hover) and (pointer: fine) {
  .reader-image-preview-tool:hover:not(:disabled),
  .reader-image-preview-zoom-readout:hover:not(:disabled) {
    background: color-mix(in oklab, var(--md-canvas-light) 12%, transparent);
  }
}

.reader-image-preview-tool:active:not(:disabled),
.reader-image-preview-zoom-readout:active:not(:disabled) {
  transform: scale(0.92);
}

.reader-image-preview-tool:disabled,
.reader-image-preview-zoom-readout:disabled {
  opacity: 0.4;
  cursor: default;
}

.reader-image-preview-toolbar-divider {
  width: 1px;
  height: 14px;
  margin: 0 4px;
  background: color-mix(in oklab, var(--md-canvas-light) 20%, transparent);
}

.reader-image-preview-rotate-icon {
  width: 18px;
  height: 18px;
  fill: currentColor;
}

@media (prefers-reduced-motion: reduce) {
  .reader-image-preview-edge-top,
  .reader-image-preview-edge-bottom,
  .reader-image-preview-close,
  .reader-image-preview-toolbar,
  .reader-image-preview-tool,
  .reader-image-preview-zoom-readout {
    transition: none;
  }
}
</style>
