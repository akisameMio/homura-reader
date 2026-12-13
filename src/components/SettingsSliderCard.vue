<template>
  <div class="settings-slider-card">
    <div class="settings-slider-head">
      <div class="settings-slider-title">
        <span v-if="glyph" class="settings-slider-glyph" aria-hidden="true">{{ glyph }}</span>
        <MdIcon v-else-if="icon" :name="icon" :size="24" class="settings-slider-icon" />
        <span class="settings-slider-label">{{ title }}</span>
      </div>
      <b class="settings-slider-pill">{{ valueText }}</b>
    </div>
    <div class="settings-slider-control">
      <MdIconButton
        type="button"
        class="settings-slider-step"
        :title="decreaseLabel"
        :aria-label="decreaseLabel"
        :disabled="decreaseDisabled"
        @click="$emit('step', -1)"
      >
        <MdIcon name="remove" />
      </MdIconButton>
      <MdRange
        class="settings-slider-range"
        :model-value="modelValue"
        :min="min"
        :max="max"
        :step="step"
        show-ticks
        show-value-indicator
        :value-label="valueText"
        :aria-label="title"
        :aria-value-text="valueText"
        @update:model-value="$emit('update:modelValue', $event)"
      />
      <MdIconButton
        type="button"
        class="settings-slider-step"
        :title="increaseLabel"
        :aria-label="increaseLabel"
        :disabled="increaseDisabled"
        @click="$emit('step', 1)"
      >
        <MdIcon name="add" />
      </MdIconButton>
    </div>
    <div v-if="$slots.footer" class="settings-slider-footer">
      <slot name="footer"></slot>
    </div>
  </div>
</template>

<script setup lang="ts">
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdRange from './MdRange.vue';

defineProps<{
  title: string;
  valueText: string;
  modelValue: number;
  min: number;
  max: number;
  step?: number;
  icon?: string;
  glyph?: string;
  decreaseLabel: string;
  increaseLabel: string;
  decreaseDisabled?: boolean;
  increaseDisabled?: boolean;
}>();

defineEmits<{
  'update:modelValue': [value: number];
  step: [delta: -1 | 1];
}>();
</script>

<style scoped>
.settings-slider-card {
  min-width: 0;
  padding: var(--settings-detail-card-padding-y, 16px) var(--settings-detail-card-padding-x, 18px);
  border-radius: var(--settings-detail-card-radius, 20px);
  background: var(--md-surface);
  color: var(--md-on-surface);
}

.settings-slider-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.settings-slider-title {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
}

.settings-slider-glyph {
  display: inline-flex;
  align-items: center;
  height: 24px;
  color: var(--md-on-surface);
  font-size: 22px;
  font-weight: 500;
  line-height: 1;
  letter-spacing: -0.02em;
}

.settings-slider-icon {
  width: 24px;
  height: 24px;
  font-size: 24px;
  color: var(--md-on-surface);
}

.settings-slider-label {
  color: var(--md-on-surface-variant);
  font-size: var(--settings-detail-row-title-size, 14px);
  font-weight: 500;
  line-height: 1.4;
}

.settings-slider-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  box-sizing: border-box;
  min-width: 76px;
  min-height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
  font-size: 13px;
  font-weight: 620;
  line-height: 1;
  text-align: center;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.settings-slider-control {
  display: flex;
  align-items: center;
  gap: 12px;
}

.settings-slider-step {
  display: grid;
  place-items: center;
  flex: none;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
}

.settings-slider-step:disabled {
  opacity: 0.42;
  cursor: default;
}

.settings-slider-step:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.settings-slider-step :deep(.md3-icon) {
  width: 20px;
  height: 20px;
  font-size: 20px;
}

.settings-slider-range {
  width: 100%;
  min-width: 0;
  flex: 1;
}

.settings-slider-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 10px 14px;
  margin-top: 8px;
}

@container settings (max-width: 699px) {
  .settings-slider-card {
    padding: var(--settings-detail-card-padding-y, 16px) var(--settings-detail-card-padding-x, 16px);
  }
}
</style>
