<template>
  <div class="surface-mode-preview" :class="{ 'is-cards': cards && isReader }" role="group" :aria-label="isReader ? t('阅读模式') : t('表面')">
    <template v-for="option in options" :key="option.value">
      <div
        v-if="cards && isReader && option.value === 'settings'"
        class="surface-mode-option is-follow"
        :class="{ 'is-selected': selectedValue === option.value }"
      >
        <button
          type="button"
          class="surface-mode-follow-trigger"
          :title="t(option.title)"
          :aria-label="`${t(option.label)}: ${optionDescription(option)}`"
          :aria-pressed="selectedValue === option.value"
          @click="selectMode(option.value, $event)"
        >
          <span
            class="surface-mode-card"
            :class="{ 'is-selected': selectedValue === option.value }"
            :data-theme="previewTheme(option)"
            :data-mode="previewMode(option)"
            :data-black="previewBlack(option)"
          >
            <span class="surface-mode-sheet" :class="sheetClass(option)" aria-hidden="true">
              <span class="surface-mode-sample-top">
                <b class="surface-mode-sample-glyph">Aa</b>
                <span class="surface-mode-sample-folio">01</span>
              </span>
              <span class="surface-mode-sample-lines">
                <i class="is-indent"></i>
                <i></i>
                <i class="is-short"></i>
              </span>
            </span>
          </span>

          <span class="surface-mode-meta">
            <span class="surface-mode-meta-head">
              <span class="surface-mode-note">{{ t(option.label) }}</span>
              <Transition name="surface-check">
                <span v-if="selectedValue === option.value" class="surface-mode-check" aria-hidden="true">
                  <MdIcon name="check" />
                </span>
              </Transition>
            </span>
            <span class="surface-mode-description">{{ optionDescription(option) }}</span>
          </span>
        </button>

        <MdSegmentedControl
          class="surface-mode-follow-capsule"
          data-sheet-no-drag
          icon-only
          :icon-size="17"
          :model-value="theme.surfaceMode"
          :options="followSurfaceOptions"
          aria-label="表面模式"
          @click="ensureFollowReaderSurface"
          @update:model-value="selectFollowSurfaceMode"
        />
      </div>

      <button
        v-else
        type="button"
        class="surface-mode-option"
        :class="{ 'is-selected': selectedValue === option.value, 'is-follow': option.value === 'settings' }"
        :title="t(option.title)"
        :aria-label="`${t(option.label)}: ${optionDescription(option)}`"
        :aria-pressed="selectedValue === option.value"
        @click="selectMode(option.value, $event)"
      >
        <span
          class="surface-mode-card"
          :class="{ 'is-selected': selectedValue === option.value }"
          :data-theme="previewTheme(option)"
          :data-mode="previewMode(option)"
          :data-black="previewBlack(option)"
        >
          <span class="surface-mode-sheet" :class="sheetClass(option)" aria-hidden="true">
            <template v-if="cards && isReader">
              <span class="surface-mode-sample-top">
                <b class="surface-mode-sample-glyph">Aa</b>
                <span class="surface-mode-sample-folio">01</span>
              </span>
              <span class="surface-mode-sample-lines">
                <i class="is-indent"></i>
                <i></i>
                <i class="is-short"></i>
              </span>
            </template>
            <template v-else>
              <span class="surface-mode-palette"><i></i><i></i><i></i></span>
              <span class="surface-mode-copy-block"><i></i><i></i><i></i></span>
              <span class="surface-mode-footer"><i></i><i></i></span>
              <span v-if="isReader && option.value === 'settings'" class="surface-mode-badge">{{ t('跟随') }}</span>
            </template>
          </span>
          <Transition name="surface-check">
            <span v-if="selectedValue === option.value && !(cards && isReader)" class="surface-mode-check" aria-hidden="true">
              <MdIcon name="check" />
            </span>
          </Transition>
        </span>

        <span class="surface-mode-meta">
          <span class="surface-mode-meta-head">
            <span class="surface-mode-icon" aria-hidden="true">
              <MdIcon :name="option.icon" />
            </span>
            <span class="surface-mode-note">{{ t(option.label) }}</span>
            <Transition name="surface-check">
              <span v-if="cards && isReader && selectedValue === option.value" class="surface-mode-check" aria-hidden="true">
                <MdIcon name="check" />
              </span>
            </Transition>
          </span>
          <span v-if="cards && isReader" class="surface-mode-description">{{ optionDescription(option) }}</span>
        </span>
      </button>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import {
  READER_SURFACE_MODE_OPTIONS,
  SURFACE_MODE_OPTIONS,
  useThemeStore
} from '../stores/theme.ts';
import MdIcon from './MdIcon.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

type PreviewOption = {
  value: string;
  label: string;
  note: string;
  title: string;
  icon: string;
  theme?: string;
};

const props = defineProps({
  surface: { type: String, default: 'appearance' },
  cards: { type: Boolean, default: false }
});

const theme = useThemeStore();
const isReader = computed(() => props.surface === 'reader');
const options = computed<PreviewOption[]>(() => (
  isReader.value ? READER_SURFACE_MODE_OPTIONS : SURFACE_MODE_OPTIONS
) as PreviewOption[]);
const selectedValue = computed(() => (isReader.value ? theme.readerSurfaceMode : theme.surfaceMode));
const followSurfaceOptions = SURFACE_MODE_OPTIONS;

const activeSurfaceLabel = computed(() => {
  const matched = SURFACE_MODE_OPTIONS.find(item => item.value === theme.surfaceMode);
  return matched ? t(matched.label) : t('白昼');
});

function optionDescription(option: PreviewOption) {
  if (isReader.value && option.value === 'settings') {
    return `${t('沿用应用的外观与主题设置')} · ${activeSurfaceLabel.value}`;
  }
  return t(option.note);
}

function previewMode(option: PreviewOption) {
  if (isReader.value) {
    return option.value === 'settings' ? theme.effectiveSurfaceMode : 'light';
  }
  return option.value === 'auto' ? 'light' : option.value;
}

function previewBlack(option: PreviewOption) {
  if (isReader.value && option.value === 'settings' && theme.effectiveSurfaceMode === 'dark' && theme.pureBlackMode) {
    return 'pure';
  }
  return undefined;
}

function previewTheme(option: PreviewOption) {
  return option.theme || theme.themeColor;
}

function sheetClass(option: PreviewOption) {
  if (!isReader.value && option.value === 'auto') return 'is-auto-split';
  if (isReader.value && option.value === 'parchment') return 'is-preview-parchment';
  if (isReader.value && option.value === 'green') return 'is-preview-green';
  if (isReader.value && option.value === 'blue') return 'is-preview-blue';
  return '';
}

function selectMode(mode: string, event: MouseEvent) {
  if (isReader.value) {
    if (mode !== theme.readerSurfaceMode) theme.setReaderSurfaceMode(mode);
    return;
  }
  if (mode === theme.surfaceMode) return;
  const button = event.currentTarget as HTMLElement;
  const rect = button.getBoundingClientRect();
  theme.setSurfaceMode(mode, false, {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    element: button
  });
}

function ensureFollowReaderSurface() {
  if (isReader.value && theme.readerSurfaceMode !== 'settings') {
    theme.setReaderSurfaceMode('settings');
  }
}

function selectFollowSurfaceMode(
  mode: string,
  origin?: { x: number; y: number; element?: HTMLElement } | null
) {
  ensureFollowReaderSurface();
  if (mode !== theme.surfaceMode) {
    theme.setSurfaceMode(mode, false, origin ?? null);
  }
}
</script>

<style scoped>
.surface-mode-preview {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  width: 100%;
  max-width: 280px;
  margin-inline: auto;
}

.surface-mode-option {
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  text-align: left;
  cursor: pointer;
}

.surface-mode-card {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 0.72;
  padding: 5px;
  overflow: hidden;
  border: 0.5px solid color-mix(in oklab, var(--md-outline-variant) 72%, transparent);
  border-radius: 12px;
  background: color-mix(in oklab, var(--md-surface-container) 84%, transparent);
  box-shadow: 0 10px 22px -18px color-mix(in oklab, var(--md-shadow-color-soft) 32%, transparent);
  transition:
    transform var(--md-duration-short) var(--md-ease-emphasized),
    box-shadow var(--md-duration-short) var(--md-ease-emphasized),
    border-color var(--md-duration-short) var(--md-ease-emphasized);
}

.surface-mode-sheet {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 8px;
  overflow: hidden;
  border-radius: 7px;
  background: var(--md-surface);
  box-shadow: inset 0 0 0 0.5px color-mix(in oklab, var(--md-outline-variant) 58%, transparent);
}

.surface-mode-sheet.is-auto-split {
  background: linear-gradient(
    135deg,
    var(--md-canvas-light) 0 49.4%,
    var(--md-canvas-dark) 50.6% 100%
  );
}

.surface-mode-sheet.is-preview-parchment {
  background: var(--md-parchment-paper);
}

.surface-mode-sheet.is-preview-green {
  background: var(--md-reader-green-paper);
}

.surface-mode-sheet.is-preview-blue {
  background: var(--md-reader-blue-paper);
}

.surface-mode-palette {
  display: grid;
  grid-template-columns: 1.15fr 0.88fr 1.1fr;
  height: 27px;
  overflow: hidden;
  border-radius: 7px;
}

.surface-mode-palette i:nth-child(1) {
  background: var(--md-primary);
}

.surface-mode-palette i:nth-child(2) {
  background: var(--md-tertiary);
}

.surface-mode-palette i:nth-child(3) {
  background: var(--md-secondary);
}

.surface-mode-copy-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 13px;
}

.surface-mode-copy-block i {
  display: block;
  height: 5px;
  border-radius: 999px;
}

.surface-mode-copy-block i:nth-child(1) {
  width: 67%;
  background: var(--md-primary-container);
}

.surface-mode-copy-block i:nth-child(2) {
  width: 49%;
  background: var(--md-secondary-container);
}

.surface-mode-copy-block i:nth-child(3) {
  width: 84%;
  margin-top: 7px;
  background: var(--md-tertiary-container);
}

.surface-mode-footer {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: auto;
}

.surface-mode-footer i:first-child {
  width: 17px;
  height: 17px;
  flex: 0 0 17px;
  border-radius: 50%;
  background: var(--md-primary);
}

.surface-mode-footer i:last-child {
  height: 17px;
  flex: 1;
  border-radius: 999px;
  background: var(--md-primary-container);
}

.surface-mode-check {
  position: absolute;
  top: 7px;
  right: 7px;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  background: var(--md-surface-container);
  color: var(--md-on-surface);
  box-shadow: 0 1px 4px color-mix(in oklab, var(--md-shadow-color-soft) 20%, transparent);
}

.surface-mode-check .md3-icon {
  width: 10px;
  height: 10px;
  font-size: 10px;
}

.surface-mode-badge {
  position: absolute;
  right: 6px;
  bottom: 6px;
  padding: 2px 5px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-surface-container) 82%, transparent);
  color: var(--md-on-surface-variant);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 7px;
  letter-spacing: 0.04em;
}

.surface-mode-card.is-selected {
  border-color: var(--md-primary);
  box-shadow:
    0 0 0 1.5px var(--md-primary),
    0 12px 24px -18px color-mix(in oklab, var(--md-primary) 56%, transparent);
}

.surface-mode-meta {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 0;
  margin-top: 8px;
  padding-inline: 2px;
}

.surface-mode-meta-head {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.surface-mode-icon {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  flex: 0 0 16px;
  color: var(--md-on-surface);
}

.surface-mode-icon .md3-icon {
  display: inline-flex;
  width: 16px;
  height: 16px;
  font-size: 16px;
}

.surface-mode-option.is-selected .surface-mode-icon {
  color: var(--md-primary);
}

.surface-mode-note {
  min-width: 0;
  overflow: hidden;
  color: var(--md-on-surface-variant);
  font-size: 8px;
  letter-spacing: 0.02em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.surface-mode-option:focus-visible {
  outline: none;
}

.surface-mode-option:focus-visible .surface-mode-card {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .surface-mode-option:hover .surface-mode-card {
    transform: translateY(-2px);
    box-shadow: 0 16px 26px -20px color-mix(in oklab, var(--md-shadow-color-soft) 38%, transparent);
  }

  .surface-mode-option.is-selected:hover .surface-mode-card {
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .surface-mode-card,
  .is-cards .surface-mode-option {
    transition: none;
  }

  .surface-mode-option:hover .surface-mode-card {
    transform: none;
  }
}

/* 阅读纸面卡片模式（同心圆几何 + 真实微缩书页切片 + 克制选中态） */
.surface-mode-preview.is-cards {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  max-width: none;
}

.is-cards .surface-mode-option {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 9px;
  border: 1.5px solid color-mix(in oklab, var(--md-outline-variant) 34%, transparent);
  border-radius: 20px;
  background: var(--md-surface);
  transition:
    border-color var(--md-duration-medium) var(--md-ease-emphasized),
    background-color var(--md-duration-medium) var(--md-ease-emphasized),
    transform 120ms var(--md-ease-emphasized);
}

@media (prefers-reduced-motion: no-preference) {
  .is-cards button.surface-mode-option:active {
    transform: scale(0.98);
  }

  .surface-check-enter-active {
    transition:
      opacity 180ms var(--md-ease-emphasized),
      transform 220ms var(--md-ease-emphasized);
  }

  .surface-check-leave-active {
    transition:
      opacity 120ms var(--md-ease-emphasized),
      transform 140ms var(--md-ease-emphasized);
  }

  .surface-check-enter-from,
  .surface-check-leave-to {
    opacity: 0;
    transform: scale(0.55);
  }
}

.is-cards .surface-mode-option.is-selected {
  border-color: color-mix(in oklab, var(--md-primary) 72%, transparent);
  background: color-mix(in oklab, var(--md-primary-container) 16%, var(--md-surface));
}

:global(html[data-surface-material="frosted"]) .is-cards .surface-mode-option {
  background: var(--md-glass-sheet-card);
}

:global(html[data-surface-material="frosted"]) .is-cards .surface-mode-option.is-selected {
  background: var(--md-glass-sheet-card-selected);
}

:global(html[data-surface-material="frosted"]) .surface-mode-follow-capsule {
  --md-segmented-bg: var(--md-glass-control);
}

.is-cards .surface-mode-card {
  height: 70px;
  aspect-ratio: auto;
  padding: 0;
  border: 0;
  border-radius: 12px;
  box-shadow: none;
  background: transparent;
  transform: none;
}

.is-cards .surface-mode-card.is-selected {
  border-color: transparent;
  box-shadow: none;
}

.is-cards .surface-mode-option:hover .surface-mode-card {
  transform: none;
  box-shadow: none;
}

.is-cards .surface-mode-sheet {
  justify-content: space-between;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 62%, transparent);
  border-radius: inherit;
  box-shadow: none;
  color: var(--md-on-surface);
}

.is-cards .is-preview-parchment {
  border-color: color-mix(in oklab, var(--md-parchment-rule) 78%, transparent);
  color: var(--md-parchment-ink);
}

.is-cards .is-preview-green {
  border-color: color-mix(in oklab, var(--md-reader-green-rule) 78%, transparent);
  color: var(--md-reader-green-ink);
}

.is-cards .is-preview-blue {
  border-color: color-mix(in oklab, var(--md-reader-blue-rule) 78%, transparent);
  color: var(--md-reader-blue-ink);
}

.surface-mode-sample-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.surface-mode-sample-glyph {
  font-family: 'Songti SC', Georgia, serif;
  font-size: 15px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: -0.02em;
}

.surface-mode-sample-folio {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 9px;
  line-height: 1;
  letter-spacing: 0.04em;
  opacity: 0.42;
}

.surface-mode-sample-lines {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.surface-mode-sample-lines i {
  display: block;
  width: 100%;
  height: 2px;
  border-radius: 999px;
  background: currentColor;
  opacity: 0.24;
}

.surface-mode-sample-lines i.is-indent {
  width: 86%;
  margin-left: 14%;
  opacity: 0.32;
}

.surface-mode-sample-lines i.is-short {
  width: 62%;
  opacity: 0.2;
}

.is-cards .surface-mode-meta {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  width: 100%;
  margin-top: 8px;
  padding-inline: 3px;
}

.is-cards .surface-mode-meta-head {
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  min-height: 18px;
}

.is-cards .surface-mode-icon {
  display: none;
}

.is-cards .surface-mode-note {
  font-size: 13px;
  font-weight: 600;
  color: var(--md-on-surface);
}

.surface-mode-description {
  font-size: 11px;
  line-height: 1.4;
  color: var(--md-on-surface-variant);
}

.is-cards .surface-mode-check {
  position: static;
  flex: none;
  width: 16px;
  height: 16px;
  background: var(--md-primary);
  color: var(--md-on-primary);
  box-shadow: none;
}

.is-cards .surface-mode-check .md3-icon {
  width: 10px;
  height: 10px;
  font-size: 10px;
}

/* 底部通栏：跟随设置外观 */
.is-cards .surface-mode-option.is-follow {
  grid-column: 1 / -1;
  flex-direction: row;
  align-items: center;
  gap: 10px;
  min-height: 68px;
  padding: 9px 10px 9px 9px;
  cursor: default;
}

.is-cards .surface-mode-follow-trigger {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.is-cards .surface-mode-follow-trigger:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.is-cards .is-follow .surface-mode-card {
  width: 68px;
  height: 52px;
  flex: none;
}

.is-cards .is-follow .surface-mode-sheet {
  padding: 9px 10px;
  gap: 6px;
}

.is-cards .is-follow .surface-mode-sample-glyph {
  font-size: 13px;
}

.is-cards .is-follow .surface-mode-sample-folio {
  display: none;
}

.is-cards .is-follow .surface-mode-sample-lines {
  gap: 4px;
}

.is-cards .is-follow .surface-mode-meta {
  flex: 1;
  min-width: 0;
  margin-top: 0;
  padding-inline: 0;
}

.is-cards .is-follow .surface-mode-meta-head {
  justify-content: flex-start;
}

.is-cards .is-follow .surface-mode-note {
  white-space: normal;
}

.surface-mode-follow-capsule {
  --md-segmented-bg: var(--md-surface-high);
  --md-segmented-selected-bg: var(--md-surface);
  --md-segmented-selected-color: var(--md-on-surface);
  --md-segmented-color: var(--md-on-surface-variant);
  --md-segmented-inset: 3px;
  flex: none;
  border-radius: 999px;
  box-shadow: inset 0 0 0 0.5px color-mix(in oklab, var(--md-outline-variant) 48%, transparent);
}

.surface-mode-follow-capsule :deep(.md-segmented-options),
.surface-mode-follow-capsule :deep(.md-segmented-labels) {
  grid-template-columns: repeat(3, 32px);
}

.surface-mode-follow-capsule :deep(.md-segmented-option) {
  width: 32px;
  min-height: 32px;
  height: 32px;
  padding: 0;
  border-radius: 999px;
}

.surface-mode-follow-capsule :deep(.md-segmented-thumb) {
  border-radius: 999px;
  box-shadow: inset 0 0 0 0.5px color-mix(in oklab, var(--md-outline-variant) 40%, transparent);
}

.is-cards .surface-mode-option:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.is-cards .surface-mode-option:focus-visible .surface-mode-card {
  outline: none;
}

@media (hover: hover) and (pointer: fine) {
  .is-cards .surface-mode-option:hover:not(.is-selected) {
    border-color: color-mix(in oklab, var(--md-outline-variant) 85%, transparent);
    background: color-mix(in oklab, var(--md-surface-low) 55%, var(--md-surface));
  }
}

@media (max-width: 899px) {
  .surface-mode-preview.is-cards {
    gap: 6px;
  }

  .is-cards .surface-mode-option {
    padding: 7px;
    border-radius: 16px;
  }

  .is-cards .surface-mode-card {
    height: 52px;
    border-radius: 10px;
  }

  .is-cards .surface-mode-sheet {
    padding: 7px 8px;
    gap: 4px;
  }

  .is-cards .surface-mode-sample-glyph {
    font-size: 13px;
  }

  .is-cards .surface-mode-sample-folio {
    font-size: 8px;
  }

  .is-cards .surface-mode-meta {
    margin-top: 6px;
    padding-inline: 2px;
  }

  .is-cards .surface-mode-meta-head {
    min-height: 16px;
    gap: 4px;
  }

  .is-cards .surface-mode-note {
    font-size: 12px;
  }

  .is-cards .surface-mode-description {
    font-size: 10.5px;
    line-height: 1.35;
  }

  .is-cards .surface-mode-check {
    width: 15px;
    height: 15px;
  }

  .is-cards .surface-mode-check .md3-icon {
    width: 9px;
    height: 9px;
    font-size: 9px;
  }

  .is-cards .surface-mode-option.is-follow {
    min-height: 56px;
    padding: 7px 8px 7px 7px;
    gap: 8px;
  }

  .is-cards .surface-mode-follow-trigger {
    gap: 8px;
  }

  .is-cards .is-follow .surface-mode-card {
    width: 56px;
    height: 42px;
  }

  .is-cards .is-follow .surface-mode-sheet {
    padding: 7px 8px;
    gap: 4px;
  }

  .is-cards .is-follow .surface-mode-sample-glyph {
    font-size: 12px;
  }

  .surface-mode-follow-capsule :deep(.md-segmented-options),
  .surface-mode-follow-capsule :deep(.md-segmented-labels) {
    grid-template-columns: repeat(3, 28px);
  }

  .surface-mode-follow-capsule :deep(.md-segmented-option) {
    width: 28px;
    min-height: 28px;
    height: 28px;
  }
}
</style>
