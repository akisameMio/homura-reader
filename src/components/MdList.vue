<template>
  <ul
    class="md-list"
    :class="[
      `is-variant-${variant}`,
      {
        'has-dividers': dividers,
        'is-scrollable': Boolean(maxHeight)
      }
    ]"
    :style="maxHeight ? { maxHeight } : undefined"
    :aria-label="ariaLabel || undefined"
  >
    <slot />
  </ul>
</template>

<script setup lang="ts">
withDefaults(defineProps<{
  ariaLabel?: string;
  dividers?: boolean;
  variant?: 'tonal' | 'outlined' | 'plain';
  maxHeight?: string;
}>(), {
  ariaLabel: '',
  dividers: true,
  variant: 'tonal',
  maxHeight: ''
});
</script>

<style scoped>
.md-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
  overflow: hidden;
  border-radius: 16px;
}

.md-list.is-scrollable {
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.md-list.is-scrollable::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.md-list.is-variant-tonal {
  background: var(--md-surface-low);
}

.md-list.is-variant-outlined {
  background: var(--md-surface);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 58%, transparent);
}

.md-list.is-variant-plain {
  background: transparent;
  border-radius: 0;
}

.md-list.has-dividers > :deep(li + li) {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
}

:global(html[data-surface-material="frosted"]) .md-list.is-variant-tonal {
  background: var(--md-glass-control);
  box-shadow: inset 0 0 0 1px var(--md-glass-border);
}

:global(html[data-surface-material="frosted"]) .md-list.is-variant-outlined {
  background: var(--md-glass-surface);
  box-shadow: inset 0 0 0 1px var(--md-glass-border);
}

:global(html[data-mode="dark"][data-black="pure"]) .md-list.is-variant-tonal,
:global(html[data-mode="dark"][data-black="pure"]) .md-list.is-variant-outlined {
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
}
</style>
