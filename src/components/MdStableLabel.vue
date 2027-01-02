<template>
  <span class="md-stable-label">
    <span class="md-stable-label-active">
      <MdSpinner v-if="loading" />
      <span class="md-stable-label-text">{{ label }}</span>
    </span>
    <span
      v-for="(candidate, index) in candidates"
      :key="`idle-${index}`"
      class="md-stable-label-ghost"
      aria-hidden="true"
    >{{ candidate }}</span>
    <span
      v-for="(candidate, index) in loadingCandidates"
      :key="`loading-${index}`"
      class="md-stable-label-ghost md-stable-label-ghost-loading"
      aria-hidden="true"
    >
      <span class="md-stable-label-spinner-slot" />
      <span>{{ candidate }}</span>
    </span>
  </span>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 稳定宽度文案占位组件（防胶囊按钮切换抖动）
   ----------------------------------------------------------------------------
   将所有可能状态的文案通过 inline-grid 叠放在同一格（grid-area: 1 / 1）：
   - 当前激活文案正常渲染并参与无障碍读屏；loading 为真时在文案前显示圆环；
   - 空闲候选文案仅参与宽度计算（visibility: hidden + aria-hidden）；
   - loadingCandidates 为忙碌态候选文案，占位时按圆环宽度 + 间距预留，
     使按钮在空闲/忙碌切换（含圆环出现）时宽度保持一致。
   ========================================================================== */

import MdSpinner from './MdSpinner.vue';

withDefaults(defineProps<{
  label: string;
  candidates: readonly string[];
  loading?: boolean;
  loadingCandidates?: readonly string[];
}>(), {
  loading: false,
  loadingCandidates: () => [],
});
</script>

<style scoped>
.md-stable-label {
  display: inline-grid;
  align-items: center;
  justify-items: center;
}

.md-stable-label-active,
.md-stable-label-ghost {
  grid-area: 1 / 1;
  white-space: nowrap;
}

.md-stable-label-active,
.md-stable-label-ghost-loading {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.md-stable-label-spinner-slot {
  width: 18px;
  height: 18px;
  flex: none;
}

.md-stable-label-ghost {
  visibility: hidden;
  height: 0;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
}
</style>
