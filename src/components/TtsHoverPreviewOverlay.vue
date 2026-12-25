<template>
  <div
    ref="layerEl"
    class="tts-hover-preview-layer"
    :class="{ 'is-active-speaking': variant === 'active' }"
    aria-hidden="true"
  ></div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, shallowRef, watch } from 'vue';
import { separateAdjacentLineRects, type TtsHoverRect } from '../services/ttsHighlight.ts';
import {
  axesSettled,
  makeAxis,
  prefersReducedMotion,
  snapAxes,
  stepAxes,
  type SpringAxis
} from '../services/spring.ts';

interface PillSlot {
  el: HTMLSpanElement;
  active: boolean;
  x: SpringAxis;
  y: SpringAxis;
  w: SpringAxis;
  h: SpringAxis;
  opacity: SpringAxis;
  scale: SpringAxis;
}

interface MotionProfile {
  geomStiffness: number;
  geomDamping: number;
  enterOpacityStiffness: number;
  leaveOpacityStiffness: number;
  glideMaxAxisGap: number;
}

const HOVER_PROFILE: MotionProfile = {
  geomStiffness: 620,
  geomDamping: 0.94,
  enterOpacityStiffness: 640,
  leaveOpacityStiffness: 720,
  glideMaxAxisGap: 220
};

const ACTIVE_PROFILE: MotionProfile = {
  geomStiffness: 380,
  geomDamping: 0.94,
  enterOpacityStiffness: 420,
  leaveOpacityStiffness: 500,
  glideMaxAxisGap: Infinity
};

const props = withDefaults(defineProps<{
  rects: TtsHoverRect[];
  previewKey: string;
  vertical?: boolean;
  variant?: 'hover' | 'active';
  immediate?: boolean;
}>(), {
  vertical: false,
  variant: 'hover',
  immediate: false
});

const layerEl = shallowRef<HTMLElement | null>(null);
const liveSlots: PillSlot[] = [];
const pooledEls: HTMLSpanElement[] = [];
let rafId = 0;
let lastFrameTime = 0;
let lastKey = '';
let lastPaddedRects: TtsHoverRect[] = [];
let lastBounds: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null = null;

function activeProfile(): MotionProfile {
  return props.variant === 'active' ? ACTIVE_PROFILE : HOVER_PROFILE;
}

function rectsEqual(a: readonly TtsHoverRect[], b: readonly TtsHoverRect[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      Math.abs(a[i].left - b[i].left) > 0.5
      || Math.abs(a[i].top - b[i].top) > 0.5
      || Math.abs(a[i].width - b[i].width) > 0.5
      || Math.abs(a[i].height - b[i].height) > 0.5
    ) {
      return false;
    }
  }
  return true;
}

function padRect(rect: TtsHoverRect, _vertical: boolean): TtsHoverRect {
  const pad = 1;
  return {
    left: rect.left - pad,
    top: rect.top - pad,
    width: Math.max(2, rect.width + pad * 2),
    height: Math.max(2, rect.height + pad * 2)
  };
}

function computeBounds(rects: TtsHoverRect[]) {
  if (!rects.length) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.left + r.width > right) right = r.left + r.width;
    if (r.top + r.height > bottom) bottom = r.top + r.height;
  }
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function shouldGlideBetween(
  prev: NonNullable<typeof lastBounds>,
  next: NonNullable<typeof lastBounds>,
  vertical: boolean,
  maxAxisGap: number
): boolean {
  if (vertical) {
    const prevCy = prev.top + prev.height / 2;
    const nextCy = next.top + next.height / 2;
    const sameBand = Math.abs(prevCy - nextCy) <= Math.max(220, Math.min(prev.height, next.height) * 0.9);
    const gapX = Math.max(0, Math.max(next.left - prev.right, prev.left - next.right));
    return sameBand && gapX <= maxAxisGap;
  }
  const prevCx = prev.left + prev.width / 2;
  const nextCx = next.left + next.width / 2;
  const sameCol = Math.abs(prevCx - nextCx) <= Math.max(220, Math.min(prev.width, next.width) * 0.9);
  const gapY = Math.max(0, Math.max(next.top - prev.bottom, prev.top - next.bottom));
  return sameCol && gapY <= maxAxisGap;
}

function rectCenterDistSq(a: { left: number; top: number; width: number; height: number }, b: TtsHoverRect): number {
  const dx = (a.left + a.width / 2) - (b.left + b.width / 2);
  const dy = (a.top + a.height / 2) - (b.top + b.height / 2);
  return dx * dx + dy * dy;
}

function findNearestRect(origin: { left: number; top: number; width: number; height: number }, candidates: readonly TtsHoverRect[]): TtsHoverRect {
  let best = candidates[0];
  let bestDist = rectCenterDistSq(origin, best);
  for (let i = 1; i < candidates.length; i++) {
    const d = rectCenterDistSq(origin, candidates[i]);
    if (d < bestDist) {
      bestDist = d;
      best = candidates[i];
    }
  }
  return best;
}

function acquirePillEl(): HTMLSpanElement | null {
  const container = layerEl.value;
  if (!container) return null;
  const reused = pooledEls.pop();
  if (reused) {
    reused.style.display = '';
    return reused;
  }
  const el = document.createElement('span');
  el.className = 'tts-hover-preview-rect';
  container.appendChild(el);
  return el;
}

function releasePillEl(el: HTMLSpanElement) {
  el.style.display = 'none';
  el.style.opacity = '0';
  if (pooledEls.length < 16) {
    pooledEls.push(el);
  } else {
    el.remove();
  }
}

function applySlotStyle(slot: PillSlot) {
  const s = slot.el.style;
  const opacity = Math.max(0, Math.min(1, slot.opacity.pos));
  const scale = Math.max(0.88, slot.scale.pos);
  s.transform = `translate3d(${slot.x.pos.toFixed(2)}px, ${slot.y.pos.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
  s.width = `${Math.max(0, slot.w.pos).toFixed(2)}px`;
  s.height = `${Math.max(0, slot.h.pos).toFixed(2)}px`;
  s.opacity = opacity.toFixed(3);
}

function createSlotAt(
  target: TtsHoverRect,
  immediate: boolean,
  profile: MotionProfile,
  fromRect?: TtsHoverRect
): PillSlot | null {
  const el = acquirePillEl();
  if (!el) return null;
  const start = (!immediate && fromRect) ? fromRect : target;
  const slot: PillSlot = {
    el,
    active: true,
    x: makeAxis(start.left, profile.geomStiffness, profile.geomDamping),
    y: makeAxis(start.top, profile.geomStiffness, profile.geomDamping),
    w: makeAxis(start.width, profile.geomStiffness, profile.geomDamping),
    h: makeAxis(start.height, profile.geomStiffness, profile.geomDamping),
    opacity: makeAxis(immediate ? 1 : 0, profile.enterOpacityStiffness, 1),
    scale: makeAxis(immediate ? 1 : (fromRect ? 0.985 : 0.965), profile.enterOpacityStiffness, 1)
  };
  slot.x.target = target.left;
  slot.y.target = target.top;
  slot.w.target = target.width;
  slot.h.target = target.height;
  slot.opacity.target = 1;
  slot.scale.target = 1;
  applySlotStyle(slot);
  return slot;
}

function retireSlot(slot: PillSlot, immediate: boolean, profile: MotionProfile, towardRect?: TtsHoverRect) {
  slot.active = false;
  if (immediate) {
    releasePillEl(slot.el);
    return;
  }
  if (towardRect) {
    slot.x.stiffness = profile.geomStiffness;
    slot.x.dampingRatio = profile.geomDamping;
    slot.x.target = towardRect.left;
    slot.y.stiffness = profile.geomStiffness;
    slot.y.dampingRatio = profile.geomDamping;
    slot.y.target = towardRect.top;
    slot.w.stiffness = profile.geomStiffness;
    slot.w.dampingRatio = profile.geomDamping;
    slot.w.target = towardRect.width;
    slot.h.stiffness = profile.geomStiffness;
    slot.h.dampingRatio = profile.geomDamping;
    slot.h.target = towardRect.height;
  }
  slot.opacity.stiffness = profile.leaveOpacityStiffness;
  slot.opacity.dampingRatio = 1;
  slot.opacity.target = 0;
  slot.scale.stiffness = profile.leaveOpacityStiffness;
  slot.scale.dampingRatio = 1;
  slot.scale.target = towardRect ? 0.975 : 0.98;
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function tick(now: number) {
  const dt = Math.max(0.001, Math.min((now - lastFrameTime) / 1000, 0.032));
  lastFrameTime = now;
  let anyMoving = false;

  for (let i = liveSlots.length - 1; i >= 0; i--) {
    const slot = liveSlots[i];
    const axes = [slot.x, slot.y, slot.w, slot.h, slot.opacity, slot.scale];
    stepAxes(axes, dt, 1, 0.008);
    if (!slot.active && slot.opacity.pos <= 0.012) {
      releasePillEl(slot.el);
      liveSlots.splice(i, 1);
      continue;
    }
    if (axesSettled(axes, 0.15, 0.25) && Math.abs(slot.opacity.pos - slot.opacity.target) < 0.008) {
      snapAxes(axes);
      applySlotStyle(slot);
      if (!slot.active) {
        releasePillEl(slot.el);
        liveSlots.splice(i, 1);
      }
    } else {
      applySlotStyle(slot);
      anyMoving = true;
    }
  }

  if (anyMoving && liveSlots.length > 0) {
    rafId = requestAnimationFrame(tick);
  } else {
    rafId = 0;
  }
}

function ensureLoop() {
  if (rafId || !liveSlots.length) return;
  lastFrameTime = performance.now();
  rafId = requestAnimationFrame(tick);
}

function snapAllTo(padded: TtsHoverRect[], nextKey: string, nextBounds: typeof lastBounds, profile: MotionProfile) {
  stopLoop();
  for (const slot of liveSlots) releasePillEl(slot.el);
  liveSlots.length = 0;
  for (const r of padded) {
    const slot = createSlotAt(r, true, profile);
    if (slot) liveSlots.push(slot);
  }
  lastKey = nextKey;
  lastPaddedRects = padded;
  lastBounds = nextBounds;
}

function syncPreview(nextKey: string, rawRects: TtsHoverRect[], vertical: boolean, immediate: boolean) {
  const profile = activeProfile();
  const snap = immediate || prefersReducedMotion();
  const padded = nextKey && rawRects.length > 0
    ? separateAdjacentLineRects(rawRects.map(r => padRect(r, vertical)), vertical, 2)
    : [];

  if (!padded.length) {
    lastKey = '';
    lastPaddedRects = [];
    lastBounds = null;
    if (snap) {
      stopLoop();
      for (const slot of liveSlots) releasePillEl(slot.el);
      liveSlots.length = 0;
      return;
    }
    for (const slot of liveSlots) {
      if (slot.active) retireSlot(slot, false, profile);
    }
    ensureLoop();
    return;
  }

  const nextBounds = computeBounds(padded);

  if (nextKey === lastKey && liveSlots.some(s => s.active)) {
    if (rectsEqual(padded, lastPaddedRects)) return;
    // 同一朗读句因窗口缩放/字体调整/图片加载导致坐标变化时，直接瞬时贴合新几何
    snapAllTo(padded, nextKey, nextBounds, profile);
    return;
  }

  const activeSlots = liveSlots.filter(s => s.active);

  if (snap) {
    snapAllTo(padded, nextKey, nextBounds, profile);
    return;
  }

  const canGlide = activeSlots.length > 0 && lastBounds !== null && nextBounds !== null
    && shouldGlideBetween(lastBounds, nextBounds, vertical, profile.glideMaxAxisGap);

  if (canGlide) {
    const prevSnapshotRects: TtsHoverRect[] = activeSlots.map(s => ({
      left: s.x.pos,
      top: s.y.pos,
      width: s.w.pos,
      height: s.h.pos
    }));
    const shared = Math.min(activeSlots.length, padded.length);
    for (let i = 0; i < shared; i++) {
      const slot = activeSlots[i];
      const target = padded[i];
      slot.x.stiffness = profile.geomStiffness;
      slot.x.dampingRatio = profile.geomDamping;
      slot.x.target = target.left;
      slot.y.stiffness = profile.geomStiffness;
      slot.y.dampingRatio = profile.geomDamping;
      slot.y.target = target.top;
      slot.w.stiffness = profile.geomStiffness;
      slot.w.dampingRatio = profile.geomDamping;
      slot.w.target = target.width;
      slot.h.stiffness = profile.geomStiffness;
      slot.h.dampingRatio = profile.geomDamping;
      slot.h.target = target.height;
      slot.opacity.stiffness = profile.enterOpacityStiffness;
      slot.opacity.target = 1;
      slot.scale.stiffness = profile.enterOpacityStiffness;
      slot.scale.target = 1;
    }
    // 变少行：多余色块朝最近目标色块顺势收拢并淡出
    for (let i = shared; i < activeSlots.length; i++) {
      const slot = activeSlots[i];
      const nearest = findNearestRect(prevSnapshotRects[i], padded);
      retireSlot(slot, false, profile, nearest);
    }
    // 变多行：新增色块从最近的旧色块位置顺势展开滑入
    for (let i = shared; i < padded.length; i++) {
      const target = padded[i];
      const origin = findNearestRect(target, prevSnapshotRects);
      const slot = createSlotAt(target, false, profile, origin);
      if (slot) liveSlots.push(slot);
    }
  } else {
    for (const slot of activeSlots) retireSlot(slot, false, profile);
    for (const r of padded) {
      const slot = createSlotAt(r, false, profile);
      if (slot) liveSlots.push(slot);
    }
  }

  lastKey = nextKey;
  lastPaddedRects = padded;
  lastBounds = nextBounds;
  ensureLoop();
}

watch(
  () => [props.previewKey, props.rects, props.vertical, props.immediate] as const,
  ([key, rects, vertical, immediate]) => {
    syncPreview(key, rects, vertical, immediate);
  },
  { flush: 'post' }
);

onBeforeUnmount(() => {
  stopLoop();
  for (const slot of liveSlots) slot.el.remove();
  liveSlots.length = 0;
  for (const el of pooledEls) el.remove();
  pooledEls.length = 0;
});
</script>

<style scoped>
.tts-hover-preview-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  contain: layout style;
}

.tts-hover-preview-layer :deep(.tts-hover-preview-rect) {
  position: absolute;
  left: 0;
  top: 0;
  border-radius: 4px;
  background-color: color-mix(in oklab, var(--md-primary) 13%, transparent);
  transform-origin: center;
  will-change: transform, opacity;
  pointer-events: none;
}

.tts-hover-preview-layer.is-active-speaking :deep(.tts-hover-preview-rect) {
  background-color: color-mix(in oklab, var(--md-primary) 24%, transparent);
}

:global([data-mode="dark"] .tts-hover-preview-layer.is-active-speaking .tts-hover-preview-rect) {
  background-color: color-mix(in oklab, var(--md-primary) 28%, transparent);
}
</style>
