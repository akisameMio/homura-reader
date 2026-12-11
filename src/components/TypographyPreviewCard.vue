<template>
  <section class="reader-settings-card typography-preview-card" :aria-label="t('排版预览')">
    <div class="typography-preview-head">
      <div class="typography-preview-metrics" :title="metricsTitle">
        <span class="typography-preview-title">
          <MdIcon name="auto_stories" :size="14" />
          {{ t('排版预览') }}
        </span>
        <span class="typography-preview-pill">{{ fontSize }} px</span>
        <span class="typography-preview-pill">{{ lineHeightRatio }}×</span>
        <span v-if="!verticalText" class="typography-preview-pill">{{ marginLabel }}</span>
        <span v-else class="typography-preview-pill">{{ t('竖排') }}</span>
      </div>

      <button
        v-if="hasBookExcerpt"
        type="button"
        class="typography-preview-switch"
        :aria-pressed="showBookExcerpt"
        :title="showBookExcerpt ? t('切换到中英示例') : t('切换到当前书摘')"
        @click="toggleSampleSource"
      >
        {{ showBookExcerpt ? t('当前书摘') : t('中英示例') }}
      </button>
    </div>

    <div
      class="typography-preview-stage"
      :class="[paperClass, { 'is-vertical': verticalText, 'is-margin-active': marginPulse }]"
      :data-mode="previewMode"
      :data-black="previewBlack"
      :style="stageStyle"
    >
      <template v-if="!verticalText">
        <span class="typography-margin-guide is-left" aria-hidden="true"></span>
        <span class="typography-margin-guide is-right" aria-hidden="true"></span>
      </template>

      <div class="typography-preview-content" :style="contentStyle">
        <template v-if="showBookExcerpt">
          <p class="typography-preview-excerpt" :lang="locale" :style="{ fontFamily: cjkFontStack }">
            {{ normalizedExcerpt }}
          </p>
        </template>
        <template v-else>
          <p :lang="locale" :style="{ fontFamily: cjkFontStack }">
            {{ t('夜色漫上来，海风把纸页吹得沙沙作响。') }}
          </p>
          <p lang="en" :style="{ fontFamily: mixedFontStack }">
            The tide turns at dusk.
          </p>
        </template>
      </div>

      <span class="typography-preview-fade" aria-hidden="true"></span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  READER_MARGIN_OPTIONS,
  resolveFontStack,
  resolveLineHeight
} from '../services/readerLayout.ts';
import { useThemeStore } from '../stores/theme.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdIcon from './MdIcon.vue';

const props = withDefaults(defineProps<{
  fontSize: number;
  fontFamily: string;
  latinFontFamily: string;
  lineHeight: string;
  pageMargin: string;
  verticalText?: boolean;
  fontSummary?: string;
  bookExcerpt?: string;
}>(), {
  verticalText: false,
  fontSummary: '',
  bookExcerpt: ''
});

const { t, locale } = useI18n();
const theme = useThemeStore();

const preferExcerpt = ref(true);
const marginPulse = ref(false);
let marginPulseTimer: ReturnType<typeof setTimeout> | null = null;

const normalizedExcerpt = computed(() => String(props.bookExcerpt || '').trim());
const hasBookExcerpt = computed(() => normalizedExcerpt.value.length >= 12);
const showBookExcerpt = computed(() => hasBookExcerpt.value && preferExcerpt.value);

const cjkFontStack = computed(() => resolveFontStack(props.fontFamily));
const mixedFontStack = computed(() => resolveFontStack(props.fontFamily, props.latinFontFamily));
const lineHeightRatio = computed(() => resolveLineHeight(props.lineHeight));

const marginLabel = computed(() => {
  const matched = READER_MARGIN_OPTIONS.find(option => option.value === props.pageMargin);
  return matched ? t(matched.label) : t('标准');
});

const metricsTitle = computed(() => (
  props.fontSummary
    ? `${props.fontSize} px · ${lineHeightRatio.value}× · ${props.fontSummary}`
    : `${props.fontSize} px · ${lineHeightRatio.value}×`
));

const paperClass = computed(() => {
  if (theme.readerSurfaceMode === 'parchment') return 'is-paper-parchment';
  if (theme.readerSurfaceMode === 'green') return 'is-paper-green';
  if (theme.readerSurfaceMode === 'blue') return 'is-paper-blue';
  return 'is-paper-settings';
});

const previewMode = computed(() => (
  theme.readerSurfaceMode === 'settings' ? theme.effectiveSurfaceMode : 'light'
));

const previewBlack = computed(() => (
  theme.readerSurfaceMode === 'settings' && theme.effectiveSurfaceMode === 'dark' && theme.pureBlackMode
    ? 'pure'
    : undefined
));

const previewMarginPx = computed(() => (
  props.pageMargin === 'narrow' ? '12px' : props.pageMargin === 'wide' ? '30px' : '20px'
));

const stageStyle = computed(() => ({
  '--preview-margin-x': previewMarginPx.value
}));

const contentStyle = computed(() => ({
  fontSize: `${props.fontSize}px`,
  lineHeight: String(lineHeightRatio.value)
}));

function toggleSampleSource() {
  preferExcerpt.value = !preferExcerpt.value;
}

watch(() => props.pageMargin, (next, prev) => {
  if (!prev || next === prev || props.verticalText) return;
  marginPulse.value = true;
  if (marginPulseTimer) clearTimeout(marginPulseTimer);
  marginPulseTimer = setTimeout(() => {
    marginPulse.value = false;
    marginPulseTimer = null;
  }, 750);
});

onBeforeUnmount(() => {
  if (marginPulseTimer) clearTimeout(marginPulseTimer);
});
</script>

<style scoped>
.typography-preview-card {
  padding: 12px 14px 13px;
}

.typography-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 9px;
}

.typography-preview-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}

.typography-preview-title {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-right: 2px;
  color: var(--md-on-surface-variant);
  font-size: 11.5px;
  font-weight: 600;
}

.typography-preview-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.typography-preview-switch {
  position: relative;
  flex: none;
  height: 22px;
  padding: 0 9px;
  border: 0;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-primary-container) 62%, var(--md-surface-low));
  color: var(--md-on-primary-container);
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 160ms ease, color 160ms ease;
}

.typography-preview-switch::after {
  position: absolute;
  inset: -8px -4px;
  content: '';
}

.typography-preview-switch:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

/* 固定高度微缩书页视口：调字号 / 行距时绝不引发抽屉抖动 */
.typography-preview-stage {
  --preview-paper: var(--md-surface-low);
  --preview-ink: var(--md-on-surface);
  --preview-rule: color-mix(in oklab, var(--md-outline-variant) 68%, transparent);
  --preview-guide: color-mix(in oklab, var(--md-outline) 32%, transparent);
  position: relative;
  height: 138px;
  overflow: hidden;
  border: 1px solid var(--preview-rule);
  border-radius: 13px;
  background: var(--preview-paper);
  color: var(--preview-ink);
  transition:
    background-color 220ms ease,
    color 220ms ease,
    border-color 220ms ease;
}

.typography-preview-stage.is-paper-settings[data-mode="dark"][data-black="pure"] {
  --preview-paper: var(--md-canvas-black);
}

.typography-preview-stage.is-paper-parchment {
  --preview-paper: var(--md-parchment-paper);
  --preview-ink: var(--md-parchment-ink);
  --preview-rule: color-mix(in oklab, var(--md-parchment-rule) 78%, transparent);
  --preview-guide: color-mix(in oklab, var(--md-parchment-ink-soft) 36%, transparent);
}

.typography-preview-stage.is-paper-green {
  --preview-paper: var(--md-reader-green-paper);
  --preview-ink: var(--md-reader-green-ink);
  --preview-rule: color-mix(in oklab, var(--md-reader-green-rule) 78%, transparent);
  --preview-guide: color-mix(in oklab, var(--md-reader-green-ink-soft) 36%, transparent);
}

.typography-preview-stage.is-paper-blue {
  --preview-paper: var(--md-reader-blue-paper);
  --preview-ink: var(--md-reader-blue-ink);
  --preview-rule: color-mix(in oklab, var(--md-reader-blue-rule) 78%, transparent);
  --preview-guide: color-mix(in oklab, var(--md-reader-blue-ink-soft) 36%, transparent);
}

/* 页边距参考引导线：平时极克制，切换边距档位时短暂高亮 */
.typography-margin-guide {
  position: absolute;
  top: 0;
  bottom: 0;
  width: var(--preview-margin-x);
  pointer-events: none;
  background: transparent;
  transition:
    width 220ms var(--md-ease-emphasized),
    background-color 240ms ease;
}

.typography-margin-guide::after {
  position: absolute;
  top: 8px;
  bottom: 8px;
  width: 0;
  border-left: 1px dashed var(--preview-guide);
  opacity: 0.42;
  content: '';
  transition: opacity 220ms ease, border-color 220ms ease;
}

.typography-margin-guide.is-left {
  left: 0;
}

.typography-margin-guide.is-left::after {
  right: 0;
}

.typography-margin-guide.is-right {
  right: 0;
}

.typography-margin-guide.is-right::after {
  left: 0;
}

.typography-preview-stage.is-margin-active .typography-margin-guide {
  background: color-mix(in oklab, var(--md-primary) 7%, transparent);
}

.typography-preview-stage.is-margin-active .typography-margin-guide::after {
  border-color: var(--md-primary);
  opacity: 0.78;
}

.typography-preview-content {
  position: relative;
  height: 100%;
  padding: 13px var(--preview-margin-x) 16px;
  overflow: hidden;
  transition: padding-inline 220ms var(--md-ease-emphasized);
}

.typography-preview-content p {
  letter-spacing: 0.01em;
  overflow-wrap: anywhere;
}

.typography-preview-content p + p {
  margin-top: 0.42em;
}

.typography-preview-excerpt {
  text-indent: 2em;
}

/* 竖排真实预览 */
.typography-preview-stage.is-vertical .typography-preview-content {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  writing-mode: vertical-rl;
  text-orientation: mixed;
  padding: 12px 16px;
}

.typography-preview-stage.is-vertical .typography-preview-content p + p {
  margin-top: 0;
  margin-inline-start: 0.5em;
}

/* 边缘柔和渐隐，大字号裁切不生硬 */
.typography-preview-fade {
  position: absolute;
  inset: auto 0 0;
  height: 26px;
  pointer-events: none;
  background: linear-gradient(to bottom, transparent, var(--preview-paper) 92%);
}

.typography-preview-stage.is-vertical .typography-preview-fade {
  inset: 0 auto 0 0;
  width: 28px;
  height: auto;
  background: linear-gradient(to left, transparent, var(--preview-paper) 92%);
}

@media (hover: hover) and (pointer: fine) {
  .typography-preview-switch:hover {
    background: var(--md-primary-container);
  }
}

@media (max-width: 899px) {
  .typography-preview-card {
    padding: 10px 12px 11px;
  }

  .typography-preview-head {
    margin-bottom: 8px;
  }

  .typography-preview-stage {
    height: 124px;
    border-radius: 12px;
  }

  .typography-preview-content {
    padding: 11px var(--preview-margin-x) 14px;
  }

  .typography-preview-stage.is-vertical .typography-preview-content {
    padding: 10px 14px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .typography-preview-switch,
  .typography-preview-stage,
  .typography-margin-guide,
  .typography-margin-guide::after,
  .typography-preview-content {
    transition: none;
  }
}
</style>
