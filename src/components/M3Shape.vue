<template>
  <span
    class="m3-shape"
    :class="[`is-tone-${tone}`, { 'has-content': hasContent }]"
    :style="rootStyle"
    :aria-hidden="!ariaLabel ? 'true' : undefined"
    :aria-label="ariaLabel || undefined"
    :role="ariaLabel ? 'img' : undefined"
  >
    <svg
      class="m3-shape-svg"
      :viewBox="M3_SHAPE_VIEWBOX"
      focusable="false"
      aria-hidden="true"
    >
      <path :d="shapePath" />
    </svg>
    <span v-if="hasContent" class="m3-shape-content">
      <slot>
        <MdIcon v-if="icon" :name="icon" :size="resolvedIconSize" />
      </slot>
    </span>
  </span>
</template>

<script setup lang="ts">
import { computed, useSlots, type PropType } from 'vue';
import { getM3ShapePath, M3_SHAPE_VIEWBOX, type M3ShapeName } from '../services/m3Shapes.ts';
import MdIcon from './MdIcon.vue';

export type M3ShapeTone = 'primary' | 'secondary' | 'tertiary' | 'danger' | 'surface' | 'inherit';

const props = defineProps({
  name: { type: String as PropType<M3ShapeName>, default: 'sunny' },
  size: { type: [Number, String], default: '' },
  icon: { type: String, default: '' },
  iconSize: { type: Number, default: 0 },
  tone: { type: String as PropType<M3ShapeTone>, default: 'primary' },
  ariaLabel: { type: String, default: '' }
});

const slots = useSlots();
const shapePath = computed(() => getM3ShapePath(props.name));
const hasContent = computed(() => !!props.icon || !!slots.default);

const resolvedSize = computed(() => {
  if (props.size === '' || props.size === null || props.size === undefined) return '';
  return typeof props.size === 'number' ? `${props.size}px` : props.size;
});

const resolvedIconSize = computed(() => {
  if (props.iconSize > 0) return props.iconSize;
  const numeric = typeof props.size === 'number' ? props.size : parseFloat(props.size);
  if (Number.isFinite(numeric) && numeric > 0) return Math.max(14, Math.round(numeric * 0.43));
  return 24;
});

const rootStyle = computed(() => (
  resolvedSize.value ? { width: resolvedSize.value, height: resolvedSize.value } : undefined
));
</script>

<style scoped>
.m3-shape {
  position: relative;
  display: inline-grid;
  flex: none;
  place-items: center;
  user-select: none;
}

.m3-shape-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

.m3-shape-content {
  position: relative;
  z-index: 1;
  display: inline-grid;
  place-items: center;
}

.m3-shape.is-tone-primary {
  color: var(--md-on-primary-container);
}
.m3-shape.is-tone-primary .m3-shape-svg {
  fill: var(--md-primary-container);
}

.m3-shape.is-tone-secondary {
  color: var(--md-on-secondary-container);
}
.m3-shape.is-tone-secondary .m3-shape-svg {
  fill: var(--md-secondary-container);
}

.m3-shape.is-tone-tertiary {
  color: var(--md-on-tertiary-container);
}
.m3-shape.is-tone-tertiary .m3-shape-svg {
  fill: var(--md-tertiary-container);
}

.m3-shape.is-tone-danger {
  color: var(--md-on-error-container);
}
.m3-shape.is-tone-danger .m3-shape-svg {
  fill: var(--md-error-container);
}

.m3-shape.is-tone-surface {
  color: var(--md-on-surface-variant);
}
.m3-shape.is-tone-surface .m3-shape-svg {
  fill: var(--md-surface-container-high, var(--md-surface-high));
}

.m3-shape.is-tone-inherit .m3-shape-svg {
  fill: currentColor;
}
</style>
