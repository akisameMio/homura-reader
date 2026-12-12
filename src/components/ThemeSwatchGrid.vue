<template>
  <div
    class="theme-swatch-grid"
    :class="{ 'is-wide': wide, 'has-labels': labels && !strip, 'is-strip': strip }"
    :style="{ '--swatch-columns': columns }"
    role="group"
    :aria-label="t('主题色')"
  >
    <button
      v-for="option in THEME_OPTIONS"
      :key="option.name"
      type="button"
      class="theme-swatch-tile"
      :class="{ 'is-selected': theme.themeColor === option.name }"
      :title="t(option.title)"
      :aria-label="t(option.title)"
      :aria-pressed="theme.themeColor === option.name"
      @click="theme.setThemeColor(option.name)"
    >
      <span class="theme-swatch-disc" :style="swatchStyle(option)" aria-hidden="true"></span>
      <span v-if="theme.themeColor === option.name" class="theme-swatch-check" aria-hidden="true">
        <MdIcon name="check" />
      </span>
      <span v-if="labels && !strip" class="theme-swatch-label">{{ t(option.title.replace(' (默认)', '')) }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { THEME_OPTIONS, useThemeStore } from '../stores/theme.ts';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

defineProps({
  columns: { type: Number, default: 5 },
  wide: { type: Boolean, default: false },
  labels: { type: Boolean, default: false },
  strip: { type: Boolean, default: false }
});

const theme = useThemeStore();

type ThemeOption = (typeof THEME_OPTIONS)[number];

function swatchStyle(option: ThemeOption) {
  const [light, base, deep] = option.tones;
  return {
    '--swatch-light': light,
    '--swatch-base': base,
    '--swatch-deep': deep
  };
}
</script>

<style scoped>
.theme-swatch-grid.is-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  max-width: none;
  padding: 2px 0;
}

.is-strip .theme-swatch-tile {
  width: 44px;
  height: 44px;
  aspect-ratio: auto;
  border-radius: 50%;
}

.is-strip .theme-swatch-disc {
  width: 30px;
  height: 30px;
  background: var(--swatch-deep);
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  box-shadow: none;
}

.is-strip .is-selected .theme-swatch-disc {
  width: 26px;
  height: 26px;
  background: var(--md-primary);
  border-color: transparent;
  outline: 2px solid var(--md-primary);
  outline-offset: 3px;
}

.is-strip .theme-swatch-check {
  width: 16px;
  height: 16px;
  background: transparent;
  color: var(--md-on-primary);
  box-shadow: none;
}

.is-strip .theme-swatch-check .md3-icon {
  width: 16px;
  height: 16px;
  font-size: 16px;
}

@container theme-palette (width < 530px) {
  .theme-swatch-grid.is-strip {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    justify-items: center;
    gap: 8px 4px;
  }
}

.theme-swatch-grid.has-labels .theme-swatch-tile {
  aspect-ratio: auto;
  min-height: 66px;
  grid-template-rows: 44px auto;
  gap: 6px;
}

.has-labels .theme-swatch-check {
  top: 14px;
}

.theme-swatch-label {
  color: var(--md-on-surface-variant);
  font-size: 10px;
  white-space: nowrap;
}

.theme-swatch-grid.is-wide {
  grid-template-columns: repeat(var(--swatch-columns, 10), minmax(0, 1fr));
  gap: 8px;
  max-width: none;
}

.theme-swatch-grid.is-wide .theme-swatch-tile {
  min-height: 44px;
  aspect-ratio: auto;
}

.theme-swatch-grid.is-wide .theme-swatch-disc {
  width: 32px;
}
</style>
