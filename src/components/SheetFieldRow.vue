<template>
  <div
    class="sheet-field-row"
    :class="{
      'is-focused': focused,
      'is-disabled': disabled,
      'is-multiline': multiline,
      'is-monospace': monospace,
      'is-tabular': tabularNums,
      'has-trailing': Boolean($slots.trailing)
    }"
  >
    <div class="sheet-field-main">
      <label :for="resolvedId" class="sheet-field-label-wrap">
        <span class="sheet-field-label">{{ label }}</span>
        <span class="sheet-field-control">
          <textarea
            v-if="multiline"
            :id="resolvedId"
            ref="inputEl"
            class="sheet-field-input sheet-field-textarea"
            :value="modelValue"
            :rows="rows"
            :maxlength="maxlength"
            :placeholder="placeholder"
            :autocomplete="autocomplete"
            :autocapitalize="autocapitalize"
            :spellcheck="spellcheck"
            :required="required"
            :disabled="disabled"
            :aria-describedby="hint ? hintId : undefined"
            @input="onInput"
            @focus="onFocus"
            @blur="onBlur"
            @keydown="emit('keydown', $event)"
          ></textarea>
          <input
            v-else
            :id="resolvedId"
            ref="inputEl"
            class="sheet-field-input"
            :value="modelValue"
            :type="type"
            :maxlength="maxlength"
            :placeholder="placeholder"
            :inputmode="inputmode"
            :autocomplete="autocomplete"
            :autocapitalize="autocapitalize"
            :spellcheck="spellcheck"
            :min="min"
            :max="max"
            :step="step"
            :required="required"
            :disabled="disabled"
            :aria-describedby="hint ? hintId : undefined"
            @input="onInput"
            @focus="onFocus"
            @blur="onBlur"
            @keydown="emit('keydown', $event)"
          />
          <span v-if="suffix && !multiline" class="sheet-field-suffix" aria-hidden="true">{{ suffix }}</span>
        </span>
      </label>

      <div v-if="$slots.trailing" class="sheet-field-trailing">
        <slot name="trailing" />
      </div>
    </div>

    <p v-if="hint" :id="hintId" class="sheet-field-hint">{{ hint }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';

let uidCounter = 0;

const props = withDefaults(defineProps<{
  modelValue: string | number;
  id?: string;
  label: string;
  type?: string;
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  hint?: string;
  suffix?: string;
  maxlength?: number | string;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  inputmode?: 'none' | 'text' | 'tel' | 'url' | 'email' | 'numeric' | 'decimal' | 'search';
  autocomplete?: string;
  autocapitalize?: string;
  spellcheck?: boolean | 'true' | 'false';
  required?: boolean;
  disabled?: boolean;
  monospace?: boolean;
  tabularNums?: boolean;
}>(), {
  type: 'text',
  multiline: false,
  rows: 3,
  required: false,
  disabled: false,
  monospace: false,
  tabularNums: false
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  focus: [event: FocusEvent];
  blur: [event: FocusEvent];
  keydown: [event: KeyboardEvent];
}>();

const fallbackId = `sheet-field-${++uidCounter}`;
const resolvedId = computed(() => props.id || fallbackId);
const hintId = computed(() => `${resolvedId.value}-hint`);
const inputEl = shallowRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
const focused = ref(false);

function onInput(event: Event) {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement;
  emit('update:modelValue', target.value);
}

function onFocus(event: FocusEvent) {
  focused.value = true;
  emit('focus', event);
}

function onBlur(event: FocusEvent) {
  focused.value = false;
  emit('blur', event);
}

function focus(options?: FocusOptions) {
  inputEl.value?.focus(options);
}

function select() {
  inputEl.value?.select();
}

function blur() {
  inputEl.value?.blur();
}

defineExpose({ focus, select, blur, el: inputEl });
</script>

<style scoped>
.sheet-field-row {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-width: 0;
  min-height: 54px;
  padding: 10px 16px;
  background: transparent;
  transition: background-color var(--md-duration-short, 180ms) var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1));
}

.sheet-field-row::after {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 2px;
  border-radius: 0;
  background: var(--md-primary);
  opacity: 0;
  transform: scaleX(0);
  transform-origin: center;
  content: '';
  pointer-events: none;
  transition:
    transform 180ms var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1)),
    opacity 150ms var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1));
}

.sheet-field-row.is-focused {
  background: color-mix(in oklab, var(--md-primary) 5%, transparent);
}

.sheet-field-row.is-focused::after {
  opacity: 1;
  transform: scaleX(1);
}

.sheet-field-row.is-disabled {
  opacity: 0.45;
}

.sheet-field-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.sheet-field-row.is-multiline .sheet-field-main {
  align-items: flex-start;
}

.sheet-field-label-wrap {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
  cursor: text;
}

.sheet-field-row.is-disabled .sheet-field-label-wrap {
  cursor: default;
}

.sheet-field-label {
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.35;
  transition: color var(--md-duration-short, 180ms) var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1));
}

.sheet-field-row.is-focused .sheet-field-label {
  color: var(--md-primary);
}

.sheet-field-control {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.sheet-field-input {
  box-sizing: border-box;
  flex: 1;
  width: 0;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--md-on-surface);
  font: inherit;
  font-size: 13px;
  font-weight: 450;
  line-height: 1.45;
  caret-color: var(--md-primary);
}

.sheet-field-input::placeholder {
  color: color-mix(in oklab, var(--md-on-surface-variant) 58%, transparent);
  opacity: 1;
}

.sheet-field-input:focus,
.sheet-field-input:focus-visible {
  outline: none;
}

.sheet-field-input:disabled {
  cursor: default;
}

.sheet-field-input[type='number'] {
  appearance: textfield;
  -moz-appearance: textfield;
}

.sheet-field-input[type='number']::-webkit-outer-spin-button,
.sheet-field-input[type='number']::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.sheet-field-row.is-monospace .sheet-field-input {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
}

.sheet-field-row.is-tabular .sheet-field-input {
  font-variant-numeric: tabular-nums;
}

.sheet-field-textarea {
  width: 100%;
  min-height: 60px;
  padding-top: 2px;
  line-height: 1.55;
  resize: none;
}

.sheet-field-suffix {
  flex: none;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  user-select: none;
}

.sheet-field-trailing {
  display: flex;
  flex: none;
  align-items: center;
  margin-inline-end: -6px;
}

.sheet-field-hint {
  margin: 6px 0 0;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

@media (hover: hover) and (pointer: fine) {
  .sheet-field-row:not(.is-focused, .is-disabled):hover {
    background: color-mix(in oklab, var(--md-on-surface) 3.5%, transparent);
  }
}

html[data-surface-material="frosted"] .sheet-field-row.is-focused {
  background: color-mix(in oklab, var(--md-primary) 8%, transparent);
}

@media (max-width: 899px) {
  .sheet-field-row {
    padding: 10px 14px;
  }

  .sheet-field-input {
    font-size: 16px;
    scroll-margin-block: 16px;
  }

  .sheet-field-row.is-monospace .sheet-field-input {
    font-size: 15px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .sheet-field-row,
  .sheet-field-row::after,
  .sheet-field-label {
    transition: none;
  }
}
</style>
