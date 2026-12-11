<template>
  <div class="md-segmented-row" :class="{ 'is-centered': centered }">
    <span v-if="!centered" class="md-segmented-row-label">
      <MdIcon v-if="icon" :name="icon" />
      <span>{{ t(label) }}</span>
      <slot name="hint" />
    </span>
    <span v-if="readonly" class="md-segmented-row-value">{{ t(selectedOption?.label) }}</span>
    <MdSegmentedControl
      v-else
      class="md-segmented-row-control"
      data-sheet-no-drag
      :aria-label="label"
      :model-value="modelValue"
      :options="options"
      :disabled="disabled"
      @update:model-value="(value, origin) => $emit('update:modelValue', value, origin)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, type PropType } from 'vue';
import MdIcon from './MdIcon.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const props = defineProps({
  label: { type: String, required: true },
  icon: { type: String, default: '' },
  modelValue: { type: [String, Number], required: true },
  options: { type: Array as PropType<InstanceType<typeof MdSegmentedControl>['$props']['options']>, required: true },
  disabled: { type: Boolean, default: false },
  readonly: { type: Boolean, default: false },
  centered: { type: Boolean, default: false }
});

defineEmits(['update:modelValue']);

const selectedOption = computed(() => props.options.find(option => option.value === props.modelValue));
</script>

<style scoped>
.md-segmented-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--md-space-100) var(--md-space-150);
}

.md-segmented-row.is-centered {
  justify-content: center;
}

.md-segmented-row-label {
  display: inline-flex;
  align-items: center;
  gap: var(--md-space-150);
  min-inline-size: 0;
  color: var(--md-on-surface);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.md-segmented-row-label > .md3-icon {
  color: var(--md-on-surface-variant);
}

.md-segmented-row-value {
  margin-inline-start: auto;
  color: var(--md-on-surface-variant);
  font-size: 14px;
}

.md-segmented-row-control {
  inline-size: max-content;
  min-inline-size: min(152px, 100%);
  max-inline-size: 100%;
  margin-inline-start: auto;
  border-radius: 999px;
}

.md-segmented-row.is-centered .md-segmented-row-value,
.md-segmented-row.is-centered .md-segmented-row-control {
  margin-inline-start: 0;
}

.md-segmented-row.is-centered .md-segmented-row-control {
  min-inline-size: min(256px, 100%);
}

.md-segmented-row-control :deep(.md-segmented-option) {
  min-height: var(--md-space-500);
  border-radius: 999px;
  font-size: 14px;
  white-space: normal;
  overflow-wrap: anywhere;
}

.md-segmented-row-control :deep(button.md-segmented-option) {
  position: relative;
  overflow: visible;
}

.md-segmented-row-control :deep(button.md-segmented-option::after) {
  /* 视觉高度缩到 40px，上下各补 2px 的触控区域。 */
  position: absolute;
  inset: -2px 0;
  content: '';
}
</style>
