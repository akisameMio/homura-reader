<template>
  <svg
    class="md-spinner"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    aria-hidden="true"
  >
    <circle class="md-spinner-track" cx="12" cy="12" r="9" />
    <circle class="md-spinner-arc" cx="12" cy="12" r="9" />
  </svg>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 旋转圆环加载指示器
   ----------------------------------------------------------------------------
   与听书页「测试语音胶囊」忙碌态同款：24 网格双圆环，轨道 24% currentColor、
   弧线 currentColor 圆头端点；旋转 + dash 伸缩，减少动态效果时改为慢速静态弧。
   颜色跟随所在按钮的文字色（currentColor），尺寸由调用方按场景传入。
   ========================================================================== */

withDefaults(defineProps<{
  size?: number;
}>(), {
  size: 18,
});
</script>

<style scoped>
.md-spinner {
  flex: none;
  animation: md-spinner-rotate 1.4s linear infinite;
}

.md-spinner-track {
  fill: none;
  stroke: color-mix(in oklab, currentColor 24%, transparent);
  stroke-width: 2.6;
}

.md-spinner-arc {
  fill: none;
  stroke: currentColor;
  stroke-width: 2.6;
  stroke-linecap: round;
  stroke-dasharray: 4 56;
  stroke-dashoffset: 0;
  animation: md-spinner-dash 1.4s ease-in-out infinite;
}

@keyframes md-spinner-rotate {
  to {
    transform: rotate(360deg);
  }
}

@keyframes md-spinner-dash {
  0% {
    stroke-dasharray: 4 56;
    stroke-dashoffset: 0;
  }
  50% {
    stroke-dasharray: 38 56;
    stroke-dashoffset: -14;
  }
  100% {
    stroke-dasharray: 4 56;
    stroke-dashoffset: -56.5;
  }
}

@media (prefers-reduced-motion: reduce) {
  .md-spinner {
    animation-duration: 2.4s;
  }

  .md-spinner-arc {
    animation: none;
    stroke-dasharray: 18 56;
    stroke-dashoffset: 0;
  }
}
</style>
