<template>
  <article class="sb-card">
    <header v-if="title || badge" class="sb-card-head">
      <div class="sb-card-copy">
        <strong v-if="title">{{ title }}</strong>
        <span v-if="subtitle">{{ subtitle }}</span>
      </div>
      <span v-if="badge" class="sb-card-badge">{{ badge }}</span>
    </header>
    <div class="sb-card-body" :class="{ 'is-flush': flush }">
      <slot />
    </div>
  </article>
</template>

<script setup lang="ts">
defineProps<{
  title?: string;
  subtitle?: string;
  badge?: string;
  flush?: boolean;
}>();
</script>

<style scoped>
.sb-card {
  min-width: 0;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 72%, transparent);
  border-radius: 20px;
  background: color-mix(in oklab, var(--md-surface-low) 92%, transparent);
  overflow: hidden;
}

.sb-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
  background: color-mix(in oklab, var(--md-surface-container) 70%, transparent);
}

.sb-card-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sb-card-copy strong {
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 650;
}

.sb-card-copy span {
  color: var(--md-on-surface-variant);
  font-size: 11px;
}

.sb-card-badge {
  flex: none;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  font-weight: 600;
}

.sb-card-body {
  padding: 16px;
}

.sb-card-body.is-flush {
  padding: 0;
}
</style>
