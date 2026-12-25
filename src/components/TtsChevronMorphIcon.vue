<template>
  <svg
    class="tts-morph-icon"
    :style="iconStyle"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2.1"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path ref="pathRef" :d="initialPath" />
  </svg>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 展开/收起箭头 (< ↔ >) 原地水平折翻 Morph 图标
   ----------------------------------------------------------------------------
   - 单段 3 顶点圆角折线沿水平方向直接插值：
       * progress = 0（left / <）：(14.5, 6.5) → (9.5, 12) → (14.5, 17.5)
       * progress = 0.5（中点 |）：经过笔直竖线并带约 0.6px 轻微纵向弹性舒展
       * progress = 1（right / >）：(9.5, 6.5) → (14.5, 12) → (9.5, 17.5)
   - 由 spring.ts（makeAxis + runSpring）在 rAF 中直接更新路径，支持连点中途
     无缝反向打断，并自动遵守 prefers-reduced-motion。
   ========================================================================== */

import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';
import {
  makeAxis,
  prefersReducedMotion,
  runSpring,
  snapAxes
} from '../services/spring.ts';

const SPRING_STIFFNESS = 340;
const SPRING_DAMPING = 0.92;
const MIDPOINT_STRETCH = 0.6;

const props = withDefaults(defineProps<{
  direction: 'left' | 'right';
  size?: number | string;
}>(), {
  size: 19
});

const pathRef = shallowRef<SVGPathElement | null>(null);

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

function buildChevronPath(progress: number): string {
  const t = Math.max(0, Math.min(1, progress));
  const endX = 14.5 - 5 * t;
  const tipX = 9.5 + 5 * t;
  const stretch = Math.sin(Math.PI * t) * MIDPOINT_STRETCH;
  const topY = 6.5 - stretch;
  const bottomY = 17.5 + stretch;
  return `M${fmt(endX)} ${fmt(topY)}L${fmt(tipX)} 12L${fmt(endX)} ${fmt(bottomY)}`;
}

const initialProgress = props.direction === 'right' ? 1 : 0;
const initialPath = buildChevronPath(initialProgress);

const progressAxis = makeAxis(initialProgress, SPRING_STIFFNESS, SPRING_DAMPING);
let cancelSpring: (() => void) | null = null;

function renderPath(progress: number) {
  pathRef.value?.setAttribute('d', buildChevronPath(progress));
}

function stopSpring() {
  if (cancelSpring) {
    cancelSpring();
    cancelSpring = null;
  }
}

watch(
  () => props.direction,
  dir => {
    progressAxis.target = dir === 'right' ? 1 : 0;
    stopSpring();

    if (prefersReducedMotion()) {
      snapAxes([progressAxis]);
      renderPath(progressAxis.pos);
      return;
    }

    cancelSpring = runSpring(
      [progressAxis],
      () => {
        renderPath(progressAxis.pos);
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
  renderPath(progressAxis.pos);
});

onBeforeUnmount(() => {
  stopSpring();
});
</script>

<style scoped>
.tts-morph-icon {
  display: inline-block;
  flex: none;
  width: var(--tts-morph-icon-size, 19px);
  height: var(--tts-morph-icon-size, 19px);
  overflow: visible;
  user-select: none;
  -webkit-user-select: none;
  pointer-events: none;
}
</style>
