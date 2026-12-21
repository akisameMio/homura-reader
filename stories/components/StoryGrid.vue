<template>
  <div class="sb-grid" :style="{ '--sb-grid-min': minWidth }">
    <slot />
  </div>
</template>

<script setup lang="ts">
withDefaults(defineProps<{
  minWidth?: string;
}>(), {
  minWidth: '320px'
});
</script>

<style scoped>
.sb-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--sb-grid-min)), 1fr));
  gap: 16px;
  align-items: start;
}
</style>
