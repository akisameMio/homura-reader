<template>
  <svg
    class="tts-morph-icon"
    :style="iconStyle"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    aria-hidden="true"
  >
    <line
      ref="outerLeftRef"
      :x1="initialFrame.outerLeft.x1"
      :y1="initialFrame.outerLeft.y1"
      :x2="initialFrame.outerLeft.x2"
      :y2="initialFrame.outerLeft.y2"
      :opacity="initialFrame.outerLeft.opacity"
    />
    <line
      ref="midLeftRef"
      :x1="initialFrame.midLeft.x1"
      :y1="initialFrame.midLeft.y1"
      :x2="initialFrame.midLeft.x2"
      :y2="initialFrame.midLeft.y2"
    />
    <line
      ref="centerRef"
      :x1="initialFrame.center.x1"
      :y1="initialFrame.center.y1"
      :x2="initialFrame.center.x2"
      :y2="initialFrame.center.y2"
      :opacity="initialFrame.center.opacity"
    />
    <line
      ref="midRightRef"
      :x1="initialFrame.midRight.x1"
      :y1="initialFrame.midRight.y1"
      :x2="initialFrame.midRight.x2"
      :y2="initialFrame.midRight.y2"
    />
    <line
      ref="outerRightRef"
      :x1="initialFrame.outerRight.x1"
      :y1="initialFrame.outerRight.y1"
      :x2="initialFrame.outerRight.x2"
      :y2="initialFrame.outerRight.y2"
      :opacity="initialFrame.outerRight.opacity"
    />
  </svg>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 关闭 (×) ↔ 回到朗读位置 (graphic_eq) 5 线形变图标
   ----------------------------------------------------------------------------
   - 双臂立起 + 中心绽放：
       * progress = 0（关闭 ×）：中侧两根线交叉为 ×，中心与外侧三根柱收束隐藏；
       * progress = 1（回到朗读位置 graphic_eq）：两斜线镜像旋转立正为第 2、4 柱，
         第 1、3、5 柱从中心向两侧与上下同步舒展显现，到位后保持静态声波。
   - 由 spring.ts（makeAxis + runSpring）在 rAF 中直接更新 SVG <line> 属性，
     支持中途无缝反向打断，并自动遵守 prefers-reduced-motion。
   ========================================================================== */

import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';
import {
  makeAxis,
  prefersReducedMotion,
  runSpring,
  snapAxes
} from '../services/spring.ts';

interface LineGeom {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  opacity?: number;
}

const SPRING_STIFFNESS = 340;
const SPRING_DAMPING = 0.92;

const props = withDefaults(defineProps<{
  returning: boolean;
  size?: number | string;
}>(), {
  size: 18
});

const outerLeftRef = shallowRef<SVGLineElement | null>(null);
const midLeftRef = shallowRef<SVGLineElement | null>(null);
const centerRef = shallowRef<SVGLineElement | null>(null);
const midRightRef = shallowRef<SVGLineElement | null>(null);
const outerRightRef = shallowRef<SVGLineElement | null>(null);

const resolvedSize = computed(() => {
  if (typeof props.size === 'number') return `${props.size}px`;
  const trimmed = props.size.trim();
  return /^\d+(\.\d+)?$/.test(trimmed) ? `${trimmed}px` : trimmed;
});

const iconStyle = computed(() => ({
  '--tts-morph-icon-size': resolvedSize.value
}));

function lerp(a: number, b: number, t: number): number {
  return Number((a + (b - a) * t).toFixed(2));
}

function ramp(t: number, start: number, end: number): number {
  if (t <= start) return 0;
  if (t >= end) return 1;
  return Number(((t - start) / (end - start)).toFixed(3));
}

function buildFrame(progress: number) {
  const t = Math.max(0, Math.min(1, progress));
  const centerOpacity = ramp(t, 0.05, 0.45);
  const outerOpacity = ramp(t, 0.15, 0.65);

  return {
    outerLeft: {
      x1: lerp(9.5, 4, t),
      y1: lerp(12, 11, t),
      x2: lerp(9.5, 4, t),
      y2: lerp(12, 13, t),
      opacity: outerOpacity
    } satisfies LineGeom,
    midLeft: {
      x1: lerp(6.5, 8, t),
      y1: lerp(6.5, 7, t),
      x2: lerp(17.5, 8, t),
      y2: lerp(17.5, 17, t)
    } satisfies LineGeom,
    center: {
      x1: 12,
      y1: lerp(12, 3, t),
      x2: 12,
      y2: lerp(12, 21, t),
      opacity: centerOpacity
    } satisfies LineGeom,
    midRight: {
      x1: lerp(17.5, 16, t),
      y1: lerp(6.5, 7, t),
      x2: lerp(6.5, 16, t),
      y2: lerp(17.5, 17, t)
    } satisfies LineGeom,
    outerRight: {
      x1: lerp(14.5, 20, t),
      y1: lerp(12, 11, t),
      x2: lerp(14.5, 20, t),
      y2: lerp(12, 13, t),
      opacity: outerOpacity
    } satisfies LineGeom
  };
}

function applyLine(el: SVGLineElement | null, geom: LineGeom) {
  if (!el) return;
  el.setAttribute('x1', String(geom.x1));
  el.setAttribute('y1', String(geom.y1));
  el.setAttribute('x2', String(geom.x2));
  el.setAttribute('y2', String(geom.y2));
  if (geom.opacity !== undefined) {
    el.setAttribute('opacity', String(geom.opacity));
  }
}

const initialProgress = props.returning ? 1 : 0;
const initialFrame = buildFrame(initialProgress);

const progressAxis = makeAxis(initialProgress, SPRING_STIFFNESS, SPRING_DAMPING);
let cancelSpring: (() => void) | null = null;

function renderFrame(progress: number) {
  const frame = buildFrame(progress);
  applyLine(outerLeftRef.value, frame.outerLeft);
  applyLine(midLeftRef.value, frame.midLeft);
  applyLine(centerRef.value, frame.center);
  applyLine(midRightRef.value, frame.midRight);
  applyLine(outerRightRef.value, frame.outerRight);
}

function stopSpring() {
  if (cancelSpring) {
    cancelSpring();
    cancelSpring = null;
  }
}

watch(
  () => props.returning,
  isReturning => {
    progressAxis.target = isReturning ? 1 : 0;
    stopSpring();

    if (prefersReducedMotion()) {
      snapAxes([progressAxis]);
      renderFrame(progressAxis.pos);
      return;
    }

    cancelSpring = runSpring(
      [progressAxis],
      () => {
        renderFrame(progressAxis.pos);
      },
      () => {
        cancelSpring = null;
      },
      {
        damping: SPRING_DAMPING,
        posEpsilon: 0.0015,
        velEpsilon: 0.015
      }
    );
  }
);

onMounted(() => {
  renderFrame(progressAxis.pos);
});

onBeforeUnmount(() => {
  stopSpring();
});
</script>

<style scoped>
.tts-morph-icon {
  display: inline-block;
  flex: none;
  width: var(--tts-morph-icon-size, 18px);
  height: var(--tts-morph-icon-size, 18px);
  overflow: visible;
  user-select: none;
  -webkit-user-select: none;
  pointer-events: none;
}
</style>
