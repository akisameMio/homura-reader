<template>
  <span class="shelf-tool-tooltip" :class="{ 'align-end': alignEnd }">
    <slot />
    <span class="shelf-tool-tooltip-label" aria-hidden="true">{{ label }}</span>
  </span>
</template>

<script setup lang="ts">
defineProps({
  label: { type: String, required: true },
  alignEnd: Boolean
});
</script>

<style scoped>
.shelf-tool-tooltip {
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
}
.shelf-tool-tooltip-label {
  --tooltip-x: -50%;
  position: absolute;
  z-index: 1;
  top: calc(100% + 6px);
  left: 50%;
  transform: translate(var(--tooltip-x), -3px);
  width: max-content;
  padding: 5px 10px;
  border-radius: 10px;
  background: color-mix(in oklab, var(--md-on-surface) 90%, var(--md-surface));
  color: var(--md-surface);
  font-size: 12px;
  font-weight: 550;
  line-height: 16px;
  opacity: 0;
  visibility: hidden;
}
.shelf-tool-tooltip-label::before {
  content: '';
  position: absolute;
  inset: -6px 0 100%;
}
.align-end .shelf-tool-tooltip-label {
  left: auto;
  right: 0;
  --tooltip-x: 0;
}
.shelf-tool-tooltip > :deep(button:disabled) {
  pointer-events: none;
}
.shelf-tool-tooltip:has(> :focus-visible) .shelf-tool-tooltip-label {
  opacity: 1;
  transform: translate(var(--tooltip-x), 0);
  visibility: visible;
}
@media (hover: hover) and (pointer: fine) {
  .shelf-tool-tooltip.is-tooltip-hovered .shelf-tool-tooltip-label {
    opacity: 1;
    transform: translate(var(--tooltip-x), 0);
    visibility: visible;
    transition:
      visibility 0s linear 360ms,
      opacity 140ms var(--md-ease-emphasized) 360ms,
      transform 140ms var(--md-ease-emphasized) 360ms;
  }
}
@media (prefers-reduced-motion: reduce) {
  .shelf-tool-tooltip.is-tooltip-hovered .shelf-tool-tooltip-label {
    transform: translate(var(--tooltip-x), 0);
    transition: visibility 0s linear 360ms;
  }
}
</style>
