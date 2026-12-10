<template>
  <div class="shelf-backdrop" aria-hidden="true">
    <div class="shelf-backdrop-crop">
      <M3Shape name="puffy" tone="inherit" class="shelf-edge-shape" />
    </div>
  </div>
</template>

<script setup lang="ts">
import M3Shape from './M3Shape.vue';
</script>

<style scoped>
  .shelf-backdrop {
    position: sticky;
    bottom: 0;
    z-index: -1;
    flex: none;
    width: 100%;
    height: 0;
    pointer-events: none;
    user-select: none;
  }

  .has-contained-shelf-scroll .shelf-backdrop {
    position: absolute;
    inset: auto 0 0;
  }

  .shelf-backdrop-crop {
    position: absolute;
    inset: auto 0 0;
    height: 112px;
    overflow: hidden;
  }

  .shelf-edge-shape {
    position: absolute;
    right: -24px;
    bottom: -212px;
    width: 360px;
    height: 360px;
    color: var(--md-shelf-pebble);
    opacity: var(--md-shelf-decoration-opacity);
  }

  @media (max-width: 899px) {
    .shelf-backdrop { display: none; }
  }
</style>
