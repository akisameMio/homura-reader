<template>
  <li class="md-list-item" :class="{ 'is-clickable': clickable, 'is-disabled': disabled }">
    <component
      :is="clickable ? 'button' : 'div'"
      :type="clickable ? 'button' : undefined"
      :disabled="clickable ? disabled : undefined"
      class="md-list-item-inner"
      @click="onClick"
    >
      <div v-if="$slots.leading" class="md-list-item-leading">
        <slot name="leading" />
      </div>
      <div class="md-list-item-content">
        <div class="md-list-item-title">
          <slot>{{ title }}</slot>
        </div>
        <div v-if="subtitle || $slots.subtitle" class="md-list-item-subtitle">
          <slot name="subtitle">{{ subtitle }}</slot>
        </div>
      </div>
      <div v-if="$slots.trailing" class="md-list-item-trailing">
        <slot name="trailing" />
      </div>
    </component>
  </li>
</template>

<script setup lang="ts">
const props = withDefaults(defineProps<{
  title?: string;
  subtitle?: string;
  clickable?: boolean;
  disabled?: boolean;
}>(), {
  title: '',
  subtitle: '',
  clickable: false,
  disabled: false
});

const emit = defineEmits<{
  (e: 'click', event: MouseEvent): void;
}>();

function onClick(event: MouseEvent) {
  if (!props.clickable || props.disabled) return;
  emit('click', event);
}
</script>

<style scoped>
.md-list-item {
  min-width: 0;
  list-style: none;
}

.md-list-item-inner {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-width: 0;
  min-height: 48px;
  padding: 10px 12px 10px 14px;
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  font: inherit;
  text-align: left;
  transition: background-color 150ms ease;
}

.md-list-item.is-clickable .md-list-item-inner {
  cursor: pointer;
}

.md-list-item.is-disabled .md-list-item-inner {
  opacity: 0.45;
  cursor: default;
}

.md-list-item.is-clickable .md-list-item-inner:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

.md-list-item-leading {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
}

.md-list-item-content {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.md-list-item-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
  color: var(--md-on-surface);
}

.md-list-item-subtitle {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  line-height: 1.35;
  color: var(--md-on-surface-variant);
}

.md-list-item-trailing {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 8px;
}

@media (hover: hover) and (pointer: fine) {
  .md-list-item.is-clickable:not(.is-disabled) .md-list-item-inner:hover {
    background: color-mix(in oklab, var(--md-on-surface) 6%, transparent);
  }
}

@media (prefers-reduced-motion: reduce) {
  .md-list-item-inner {
    transition: none;
  }
}
</style>
