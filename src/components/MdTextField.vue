<template>
  <div
    class="md-tf"
    :class="[
      `is-${variant}`,
      {
        'is-focused': focused,
        'is-populated': isPopulated,
        'is-floated': isFloated,
        'is-error': hasError,
        'is-disabled': disabled,
        'is-monospace': monospace,
        'is-tabular': tabularNums,
        'is-multiline': multiline,
        'has-trailing': !!$slots.trailing,
        'has-suffix': !!suffix,
        'has-count': showCounter
      }
    ]"
  >
    <div class="md-tf-box">
      <label :for="resolvedId" class="md-tf-field">
        <span v-if="label" class="md-tf-label">
          {{ label }}
        </span>

        <span v-if="showCounter && !$slots.trailing" class="md-tf-count tabular-nums" aria-hidden="true">
          {{ charCount }} / {{ maxlength }}
        </span>

        <textarea
          v-if="multiline"
          :id="resolvedId"
          ref="inputEl"
          class="md-tf-input md-tf-textarea"
          :value="modelValue"
          :name="name"
          :rows="rows"
          :placeholder="activePlaceholder"
          :autocomplete="autocomplete"
          :autocapitalize="autocapitalize"
          :spellcheck="spellcheck"
          :maxlength="maxlength"
          :required="required"
          :disabled="disabled"
          :readonly="readonly"
          :aria-invalid="hasError ? 'true' : undefined"
          :aria-describedby="describedById"
          @input="onInput"
          @focus="onFocus"
          @blur="onBlur"
          @keydown="emit('keydown', $event)"
        ></textarea>

        <input
          v-else
          :id="resolvedId"
          ref="inputEl"
          class="md-tf-input"
          :value="modelValue"
          :type="type"
          :name="name"
          :list="list"
          :placeholder="activePlaceholder"
          :autocomplete="autocomplete"
          :autocapitalize="autocapitalize"
          :inputmode="inputmode"
          :enterkeyhint="enterkeyhint"
          :spellcheck="spellcheck"
          :maxlength="maxlength"
          :min="min"
          :max="max"
          :step="step"
          :required="required"
          :disabled="disabled"
          :readonly="readonly"
          :aria-invalid="hasError ? 'true' : undefined"
          :aria-describedby="describedById"
          @input="onInput"
          @focus="onFocus"
          @blur="onBlur"
          @keydown="emit('keydown', $event)"
        />

        <span v-if="suffix && !multiline" class="md-tf-suffix" aria-hidden="true">{{ suffix }}</span>
      </label>

      <div v-if="$slots.trailing" class="md-tf-trailing">
        <slot name="trailing" />
      </div>
    </div>

    <div v-if="showSupportingRow" class="md-tf-supporting">
      <p
        v-if="hasError"
        :id="errorId"
        class="md-tf-message is-error"
        role="alert"
      >
        {{ error }}
      </p>
      <p
        v-else-if="supportingText"
        :id="supportId"
        class="md-tf-message"
      >
        {{ supportingText }}
      </p>
      <span v-else class="md-tf-spacer"></span>

      <span v-if="showCounter && !!$slots.trailing" class="md-tf-count-inline tabular-nums">
        {{ charCount }} / {{ maxlength }}
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, useSlots } from 'vue';

let uidCounter = 0;

const props = withDefaults(defineProps<{
  modelValue: string | number;
  id?: string;
  variant?: 'filled' | 'outlined';
  label?: string;
  type?: string;
  name?: string;
  list?: string;
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  supportingText?: string;
  error?: string;
  suffix?: string;
  maxlength?: number | string;
  showCount?: boolean;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  inputmode?: 'none' | 'text' | 'tel' | 'url' | 'email' | 'numeric' | 'decimal' | 'search';
  enterkeyhint?: 'enter' | 'done' | 'go' | 'next' | 'previous' | 'search' | 'send';
  autocomplete?: string;
  autocapitalize?: string;
  spellcheck?: boolean | 'true' | 'false';
  required?: boolean;
  disabled?: boolean;
  readonly?: boolean;
  monospace?: boolean;
  tabularNums?: boolean;
}>(), {
  variant: 'filled',
  type: 'text',
  multiline: false,
  rows: 3,
  showCount: false,
  required: false,
  disabled: false,
  readonly: false,
  monospace: false,
  tabularNums: false
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  input: [event: Event];
  focus: [event: FocusEvent];
  blur: [event: FocusEvent];
  keydown: [event: KeyboardEvent];
}>();

const slots = useSlots();
const fallbackId = `md-tf-${++uidCounter}`;
const resolvedId = computed(() => props.id || fallbackId);
const errorId = computed(() => `${resolvedId.value}-error`);
const supportId = computed(() => `${resolvedId.value}-support`);

const inputEl = shallowRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
const focused = ref(false);

const stringValue = computed(() => (
  props.multiline
    ? String(props.modelValue ?? '')
    : String(props.modelValue ?? '').replace(/[\r\n]/g, '')
));
const isPopulated = computed(() => stringValue.value.trim().length > 0);
const isFloated = computed(() => focused.value || isPopulated.value);
const hasError = computed(() => Boolean(props.error));
const charCount = computed(() => stringValue.value.trim().length);
const showCounter = computed(() => props.showCount && props.maxlength !== undefined && props.maxlength !== '');
const showSupportingRow = computed(() => hasError.value || Boolean(props.supportingText) || (showCounter.value && Boolean(slots.trailing)));

const describedById = computed(() => {
  if (hasError.value) return errorId.value;
  if (props.supportingText) return supportId.value;
  return undefined;
});

const activePlaceholder = computed(() => {
  if (!props.placeholder) return undefined;
  return !props.label || isFloated.value ? props.placeholder : undefined;
});

function onInput(event: Event) {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement;
  emit('update:modelValue', target.value);
  emit('input', event);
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
.md-tf {
  --md-tf-radius: 16px;
  --md-tf-height: 56px;
  --md-tf-bg: color-mix(in oklab, var(--md-on-surface) 5.5%, var(--md-surface));
  --md-tf-bg-hover: color-mix(in oklab, var(--md-on-surface) 8.5%, var(--md-surface));
  --md-tf-bg-focus: color-mix(in oklab, var(--md-primary) 5.5%, var(--md-surface));
  --md-tf-ring: color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  --md-tf-label-color: var(--md-on-surface-variant);
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
}

.md-tf.is-focused {
  --md-tf-label-color: var(--md-primary);
}

.md-tf.is-error {
  --md-tf-label-color: var(--md-error);
}

.md-tf.is-disabled {
  opacity: 0.42;
}

.md-tf-box {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  height: var(--md-tf-height);
  border-radius: var(--md-tf-radius);
  background: var(--md-tf-bg);
  box-shadow: inset 0 0 0 1px var(--md-tf-ring);
  transition:
    background-color var(--md-duration-short, 180ms) var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1)),
    box-shadow var(--md-duration-short, 180ms) var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1));
}

.md-tf-field {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  height: 100%;
  padding-inline: 16px;
  cursor: text;
}

.md-tf.is-disabled .md-tf-field {
  cursor: default;
}

.md-tf.has-trailing .md-tf-field {
  padding-inline-end: 0;
}

.md-tf.is-outlined .md-tf-box {
  background: transparent;
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-outline) 65%, transparent);
}

.md-tf.is-focused .md-tf-box {
  background: var(--md-tf-bg-focus);
  box-shadow: inset 0 0 0 2px var(--md-primary);
}

.md-tf.is-outlined.is-focused .md-tf-box {
  background: transparent;
  box-shadow: inset 0 0 0 2px var(--md-primary);
}

.md-tf.is-error .md-tf-box {
  box-shadow: inset 0 0 0 1.5px var(--md-error);
}

.md-tf.is-error.is-focused .md-tf-box {
  background: color-mix(in oklab, var(--md-error) 5.5%, var(--md-surface));
  box-shadow: inset 0 0 0 2px var(--md-error);
}

.md-tf.has-trailing .md-tf-box {
  padding-inline-end: 6px;
}

/* Floating label inside the box */
.md-tf-label {
  position: absolute;
  left: 16px;
  top: 50%;
  max-width: calc(100% - 32px);
  overflow: hidden;
  color: var(--md-tf-label-color);
  font-size: 15px;
  font-weight: 450;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
  transform: translateY(-50%);
  transform-origin: left center;
  pointer-events: none;
  transition:
    top 140ms var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1)),
    font-size 140ms var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1)),
    color var(--md-duration-short, 180ms) var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1)),
    transform 140ms var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1));
}

.md-tf.has-count .md-tf-label {
  max-width: calc(100% - 92px);
}

.md-tf.has-trailing:not(.is-floated) .md-tf-label {
  max-width: calc(100% - 60px);
}

.md-tf.is-floated .md-tf-label {
  top: 8px;
  font-size: 12px;
  font-weight: 500;
  transform: translateY(0);
}

/* Character counter in top-right corner */
.md-tf-count {
  position: absolute;
  top: 8px;
  right: 16px;
  color: color-mix(in oklab, var(--md-on-surface-variant) 78%, transparent);
  font-size: 11.5px;
  font-weight: 450;
  line-height: 16px;
  white-space: nowrap;
  pointer-events: none;
  transition: color var(--md-duration-short, 180ms) var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1));
}

.md-tf.is-error .md-tf-count {
  color: var(--md-error);
}

/* Native input: position explicitly in the bottom band when floated so WebKit/WKWebView never overlaps the label */
.md-tf-input {
  box-sizing: border-box;
  flex: 1;
  width: 100%;
  min-width: 0;
  height: 24px;
  margin: 0;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--md-on-surface);
  font: inherit;
  font-size: 15px;
  font-weight: 450;
  line-height: 24px;
  caret-color: var(--md-primary);
}

.md-tf.is-floated .md-tf-input,
.md-tf.is-populated .md-tf-input {
  align-self: flex-end;
  margin-bottom: 7px;
}

.md-tf.is-error .md-tf-input {
  caret-color: var(--md-error);
}

.md-tf.is-monospace .md-tf-input {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-size: 13.5px;
}

.md-tf.is-tabular .md-tf-input {
  font-variant-numeric: tabular-nums;
}

.md-tf-input::placeholder {
  color: color-mix(in oklab, var(--md-on-surface-variant) 58%, transparent);
  opacity: 1;
}

.md-tf-input:focus,
.md-tf-input:focus-visible {
  outline: none;
}

.md-tf-input:disabled {
  cursor: default;
}

/* Multiline textarea variant */
.md-tf.is-multiline .md-tf-box {
  height: auto;
  min-height: 92px;
  align-items: stretch;
}

.md-tf.is-multiline .md-tf-field {
  height: auto;
  align-items: flex-start;
  padding-top: 26px;
  padding-bottom: 10px;
}

.md-tf.is-multiline .md-tf-label {
  top: 18px;
  transform: none;
}

.md-tf.is-multiline.is-floated .md-tf-label {
  top: 8px;
}

.md-tf.is-multiline .md-tf-textarea {
  height: auto;
  min-height: 54px;
  align-self: stretch;
  margin-bottom: 0;
  line-height: 1.5;
  resize: vertical;
}

/* Suffix & Trailing slot */
.md-tf-suffix {
  flex: none;
  margin-inline-start: 8px;
  color: var(--md-on-surface-variant);
  font-size: 13.5px;
  font-weight: 500;
  line-height: 24px;
  user-select: none;
}

.md-tf.is-floated .md-tf-suffix,
.md-tf.is-populated .md-tf-suffix {
  align-self: flex-end;
  margin-bottom: 7px;
}

.md-tf-trailing {
  display: flex;
  align-items: center;
  flex: none;
  margin-inline-start: 4px;
  color: var(--md-on-surface-variant);
}

/* Supporting text row (only shown when error or supportingText exists) */
.md-tf-supporting {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 5px 14px 0;
  font-size: 12px;
  line-height: 1.4;
}

.md-tf-message {
  flex: 1;
  min-width: 0;
  margin: 0;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
}

.md-tf-message.is-error {
  color: var(--md-error);
}

.md-tf-spacer {
  flex: 1;
}

.md-tf-count-inline {
  flex: none;
  color: var(--md-on-surface-variant);
  white-space: nowrap;
}

.md-tf.is-error .md-tf-count-inline {
  color: var(--md-error);
}

/* Soft hover feedback — never harsh black outline */
@media (hover: hover) and (pointer: fine) {
  .md-tf:not(.is-focused, .is-error, .is-disabled):hover .md-tf-box {
    background: var(--md-tf-bg-hover);
    --md-tf-ring: color-mix(in oklab, var(--md-outline-variant) 75%, transparent);
  }
  .md-tf.is-outlined:not(.is-focused, .is-error, .is-disabled):hover .md-tf-box {
    background: color-mix(in oklab, var(--md-on-surface) 3.5%, transparent);
  }
}

/* Frosted glass material */
html[data-surface-material="frosted"] .md-tf {
  --md-tf-bg: color-mix(in oklab, var(--md-on-surface) 5.5%, transparent);
  --md-tf-bg-hover: color-mix(in oklab, var(--md-on-surface) 9%, transparent);
  --md-tf-bg-focus: color-mix(in oklab, var(--md-primary) 7%, transparent);
  --md-tf-ring: color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
}

@media (max-width: 899px) {
  .md-tf-input {
    font-size: 16px;
    scroll-margin-block: 16px;
  }
  .md-tf.is-monospace .md-tf-input {
    font-size: 15px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .md-tf-box,
  .md-tf-label,
  .md-tf-count {
    transition: none;
  }
}
</style>
