<template>
  <span class="md-stable-label">
    <span class="md-stable-label-active">{{ label }}</span>
    <span
      v-for="(candidate, index) in candidates"
      :key="index"
      class="md-stable-label-ghost"
      aria-hidden="true"
    >{{ candidate }}</span>
  </span>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 稳定宽度文案占位组件（防胶囊按钮切换抖动）
   ----------------------------------------------------------------------------
   将所有可能状态的文案通过 inline-grid 叠放在同一格（grid-area: 1 / 1）：
   - 当前激活文案正常渲染并参与无障碍读屏；
   - 候选文案仅参与宽度计算（visibility: hidden + aria-hidden），确保按钮在
     任意语言与任意状态切换下都以最长文案锁死宽度、零横向抖动。
   ========================================================================== */

defineProps<{
  label: string;
  candidates: readonly string[];
}>();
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

.md-stable-label-ghost {
  visibility: hidden;
  height: 0;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
}
</style>
