<template>
  <div class="md-slider-field" :class="{ 'is-disabled': disabled }">
    <div class="md-slider-field-head">
      <span class="md-slider-field-label">{{ label }}</span>
      <b class="md-slider-field-pill">{{ valueText }}</b>
    </div>
    <div class="md-slider-field-control">
      <MdIconButton
        type="button"
        class="md-slider-field-step"
        :aria-label="decreaseLabel"
        :disabled="disabled || modelValue <= min"
        @click="stepBy(-1)"
      >
        <MdIcon name="remove" :size="18" />
      </MdIconButton>
      <MdRange
        class="md-slider-field-range"
        :model-value="modelValue"
        :min="min"
        :max="max"
        :step="step"
        :disabled="disabled"
        show-value-indicator
        :value-label="valueText"
        :aria-label="ariaLabel || label"
        :aria-value-text="valueText"
        @update:model-value="val => emit('update:modelValue', Number(val))"
      />
      <MdIconButton
        type="button"
        class="md-slider-field-step"
        :aria-label="increaseLabel"
        :disabled="disabled || modelValue >= max"
        @click="stepBy(1)"
      >
        <MdIcon name="add" :size="18" />
      </MdIconButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdRange from './MdRange.vue';

const props = withDefaults(defineProps<{
  label: string;
  valueText: string;
  modelValue: number;
  min?: number;
  max?: number;
  step?: number;
  buttonStep?: number;
  disabled?: boolean;
  decreaseLabel: string;
  increaseLabel: string;
  ariaLabel?: string;
}>(), {
  min: 0,
  max: 100,
  step: 1,
  disabled: false
});

const emit = defineEmits<{
  'update:modelValue': [value: number];
}>();

function stepBy(delta: -1 | 1) {
  if (props.disabled) return;
  const stride = props.buttonStep ?? props.step;
  const next = Math.round((props.modelValue + delta * stride) * 10000) / 10000;
  const clamped = Math.max(props.min, Math.min(props.max, next));
  emit('update:modelValue', clamped);
}
</script>

<style scoped>
.md-slider-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.md-slider-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.md-slider-field-label {
  min-width: 0;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
}

.md-slider-field-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  box-sizing: border-box;
  min-width: 58px;
  min-height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  text-align: center;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

html[data-surface-material="frosted"] .md-slider-field-pill {
  background: var(--md-glass-control);
}

.md-slider-field-control {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.md-slider-field-step {
  --icon-button-background: transparent;
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
}

.md-slider-field-step:disabled {
  opacity: 0.42;
  cursor: default;
}

.md-slider-field-step:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.md-slider-field-range {
  width: 100%;
  min-width: 0;
  flex: 1;
}

@media (hover: hover) and (pointer: fine) {
  .md-slider-field-step:hover:not(:disabled) {
    --icon-button-background: var(--md-surface-high);
  }

  html[data-surface-material="frosted"] .md-slider-field-step:hover:not(:disabled) {
    --icon-button-background: var(--md-glass-control);
  }
}
</style>
