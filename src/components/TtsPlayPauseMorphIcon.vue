<template>
  <svg
    class="tts-morph-icon"
    :style="iconStyle"
    viewBox="0 0 24 24"
    fill="currentColor"
    stroke="currentColor"
    stroke-width="2.4"
    stroke-linejoin="round"
    stroke-linecap="round"
    aria-hidden="true"
  >
    <path ref="leftPathRef" :d="initialPaths.left" />
    <path ref="rightPathRef" :d="initialPaths.right" />
  </svg>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 播放 ↔ 暂停原地两瓣圆角 Morph 图标
   ----------------------------------------------------------------------------
   - 两段同拓扑 4 顶点闭合路径，配合 stroke-linejoin="round"（r = 1.2）形成
     Material Symbols Rounded 视觉：
       * progress = 0（播放 ▶）：两瓣在 x = 13.2 处无缝拼合为圆角实心三角形；
       * progress = 1（暂停 ||）：原地平滑分离为两根 4×14 圆角竖条。
   - 动画由 spring.ts（makeAxis + runSpring）在 rAF 中直接写 SVG path 的 d 属性，
     支持连点中途反向打断，并自动遵守 prefers-reduced-motion。
   ========================================================================== */

import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';
import {
  makeAxis,
  prefersReducedMotion,
  runSpring,
  snapAxes
} from '../services/spring.ts';

type Point = readonly [number, number];
type Quad = readonly [Point, Point, Point, Point];

const SPRING_STIFFNESS = 340;
const SPRING_DAMPING = 0.92;

// Play（t = 0）：两瓣拼合为光学居中的圆角实心三角形（右尖留 0.08 间距避免 WebKit 退化零长边）
const PLAY_LEFT: Quad = [
  [8.8, 6.4],
  [13.2, 9.2],
  [13.2, 14.8],
  [8.8, 17.6]
];
const PLAY_RIGHT: Quad = [
  [13.2, 9.2],
  [17.6, 11.96],
  [17.6, 12.04],
  [13.2, 14.8]
];

// Pause（t = 1）：外扩 r = 1.2 后精确对齐 [6..10] / [14..18] × [5..19]
const PAUSE_LEFT: Quad = [
  [7.2, 6.2],
  [8.8, 6.2],
  [8.8, 17.8],
  [7.2, 17.8]
];
const PAUSE_RIGHT: Quad = [
  [15.2, 6.2],
  [16.8, 6.2],
  [16.8, 17.8],
  [15.2, 17.8]
];

const props = withDefaults(defineProps<{
  playing: boolean;
  size?: number | string;
}>(), {
  size: 20
});

const leftPathRef = shallowRef<SVGPathElement | null>(null);
const rightPathRef = shallowRef<SVGPathElement | null>(null);

const resolvedSize = computed(() => {
  if (typeof props.size === 'number') return `${props.size}px`;
  const trimmed = props.size.trim();
  return /^\d+(\.\d+)?$/.test(trimmed) ? `${trimmed}px` : trimmed;
});

const iconStyle = computed(() => ({
  '--tts-morph-icon-size': resolvedSize.value
}));

function fmt(n: number): string {
  return Number(n.toFixed(2)).toString();
}

function interpolateQuadPath(from: Quad, to: Quad, t: number): string {
  const c = Math.max(0, Math.min(1, t));
  const x0 = from[0][0] + (to[0][0] - from[0][0]) * c;
  const y0 = from[0][1] + (to[0][1] - from[0][1]) * c;
  const x1 = from[1][0] + (to[1][0] - from[1][0]) * c;
  const y1 = from[1][1] + (to[1][1] - from[1][1]) * c;
  const x2 = from[2][0] + (to[2][0] - from[2][0]) * c;
  const y2 = from[2][1] + (to[2][1] - from[2][1]) * c;
  const x3 = from[3][0] + (to[3][0] - from[3][0]) * c;
  const y3 = from[3][1] + (to[3][1] - from[3][1]) * c;
  return `M${fmt(x0)} ${fmt(y0)}L${fmt(x1)} ${fmt(y1)}L${fmt(x2)} ${fmt(y2)}L${fmt(x3)} ${fmt(y3)}Z`;
}

function buildPaths(progress: number) {
  return {
    left: interpolateQuadPath(PLAY_LEFT, PAUSE_LEFT, progress),
    right: interpolateQuadPath(PLAY_RIGHT, PAUSE_RIGHT, progress)
  };
}

const initialProgress = props.playing ? 1 : 0;
const initialPaths = buildPaths(initialProgress);

const progressAxis = makeAxis(initialProgress, SPRING_STIFFNESS, SPRING_DAMPING);
let cancelSpring: (() => void) | null = null;

function renderPaths(progress: number) {
  const paths = buildPaths(progress);
  leftPathRef.value?.setAttribute('d', paths.left);
  rightPathRef.value?.setAttribute('d', paths.right);
}

function stopSpring() {
  if (cancelSpring) {
    cancelSpring();
    cancelSpring = null;
  }
}

watch(
  () => props.playing,
  isPlaying => {
    const target = isPlaying ? 1 : 0;
    progressAxis.target = target;
    stopSpring();

    if (prefersReducedMotion()) {
      snapAxes([progressAxis]);
      renderPaths(progressAxis.pos);
      return;
    }

    cancelSpring = runSpring(
      [progressAxis],
      () => {
        renderPaths(progressAxis.pos);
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
  renderPaths(progressAxis.pos);
});

onBeforeUnmount(() => {
  stopSpring();
});
</script>

<style scoped>
.tts-morph-icon {
  display: inline-block;
  flex: none;
  width: var(--tts-morph-icon-size, 20px);
  height: var(--tts-morph-icon-size, 20px);
  overflow: visible;
  user-select: none;
  -webkit-user-select: none;
  pointer-events: none;
}
</style>
