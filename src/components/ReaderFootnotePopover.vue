<template>
  <Transition
    enter-active-class="reader-footnote-enter-active"
    enter-from-class="reader-footnote-enter-from"
    enter-to-class="reader-footnote-enter-to"
    leave-active-class="reader-footnote-leave-active"
    leave-from-class="reader-footnote-leave-from"
    leave-to-class="reader-footnote-leave-to"
    @after-leave="onAfterLeave"
  >
    <div
      v-if="ui.footnotePreview && displayPreview"
      class="reader-footnote-layer"
      :class="{ 'is-compact': isCompact }"
    >
      <button
        type="button"
        class="reader-footnote-dismiss-backdrop"
        :aria-label="t('关闭脚注预览')"
        tabindex="-1"
        @pointerdown.stop
        @click.stop="close()"
      ></button>
      <div
        ref="cardRef"
        class="reader-footnote-popover"
        :class="[isCompact ? 'is-compact' : `is-${placement}`]"
        :style="cardStyle"
        role="dialog"
        aria-modal="false"
        :aria-label="t('脚注预览')"
        @pointerdown.stop
        @touchstart.stop
        @wheel.stop
      >
        <div
          ref="bodyRef"
          class="reader-footnote-body"
          :style="bodyFontStyle"
          v-html="displayPreview.html"
        ></div>
        <div class="reader-footnote-footer">
          <span class="reader-footnote-label" :title="displayPreview.chapterTitle || undefined">
            {{ displayPreview.label ? t('注 {0}', { 0: displayPreview.label }) : t('注释') }}
          </span>
          <button
            type="button"
            class="reader-footnote-jump"
            @click="jumpToSource()"
          >
            <span>{{ t('跳转原页') }}</span>
            <MdIcon name="chevron_right" :size="15" />
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · EPUB 脚注快速预览卡片
   ----------------------------------------------------------------------------
   桌面端按被点脚注锚点智能上下定位，手机端（<900px）落位为底部紧凑卡片；
   无暗色全屏遮罩，点外部或 Esc 只收起卡片不误触翻页。退场期间保留最后一份
   非空快照防止空壳闪烁，卡片内二次链接支持原地切换脚注或跳页。
   ========================================================================== */

import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useUiStore } from '../stores/ui.ts';
import { useViewport } from '../composables/useViewport.ts';
import { useI18n } from '../composables/useI18n.ts';
import { resolveFontStack } from '../services/readerLayout.ts';
import { openReadingUrl } from '../services/external.ts';
import { computeFootnotePopoverPosition, type ReaderFootnotePreview } from '../services/epubFootnotes.ts';
import MdIcon from './MdIcon.vue';

const reader = useReaderStore();
const ui = useUiStore();
const { isCompact } = useViewport();
const { t } = useI18n();

const displayPreview = shallowRef<ReaderFootnotePreview | null>(null);
const cardRef = shallowRef<HTMLElement | null>(null);
const bodyRef = shallowRef<HTMLElement | null>(null);
const placement = ref<'below' | 'above'>('below');
const coords = ref<{ left: number; top: number } | null>(null);

const bodyFontStyle = computed(() => ({
  fontFamily: resolveFontStack(reader.layoutConfig.fontFamily, reader.layoutConfig.latinFontFamily)
}));

const cardStyle = computed(() => {
  if (isCompact.value || !coords.value) return undefined;
  return {
    left: `${coords.value.left}px`,
    top: `${coords.value.top}px`
  };
});

function updatePosition() {
  if (isCompact.value) {
    coords.value = null;
    return;
  }
  const preview = ui.footnotePreview;
  const card = cardRef.value;
  if (!preview || !card) return;
  const rect = card.getBoundingClientRect();
  const width = rect.width || card.offsetWidth || 340;
  const height = rect.height || card.offsetHeight || 160;
  const pos = computeFootnotePopoverPosition(preview.anchorRect, { width, height }, {
    width: window.innerWidth || document.documentElement.clientWidth || 1024,
    height: window.innerHeight || document.documentElement.clientHeight || 768
  });
  placement.value = pos.placement;
  coords.value = { left: pos.left, top: pos.top };
}

watch(
  () => ui.footnotePreview,
  preview => {
    if (!preview) return;
    displayPreview.value = preview;
    void nextTick(() => {
      if (bodyRef.value) bodyRef.value.scrollTop = 0;
      updatePosition();
    });
  },
  { immediate: true }
);

watch(isCompact, () => {
  if (ui.footnotePreview) {
    void nextTick(updatePosition);
  }
});

function onAfterLeave() {
  if (!ui.footnotePreview) {
    displayPreview.value = null;
    coords.value = null;
  }
}

function close() {
  ui.closeFootnotePreview();
}

function jumpToSource() {
  const preview = displayPreview.value;
  if (!preview) return;
  close();
  void reader.followEpubLink(preview.targetHref, preview.sourceChapterIndex);
}

async function onBodyClick(event: MouseEvent) {
  const link = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[href]');
  if (!link || !displayPreview.value) return;
  event.preventDefault();
  event.stopPropagation();
  const href = (link.getAttribute('href') || '').trim();
  if (!href) return;
  if (/^https?:\/\//i.test(href)) {
    void openReadingUrl(href).catch(error => console.warn('[HOMURA] 脚注外链打开失败', error));
    return;
  }
  const sourceChapterIndex = displayPreview.value.targetChapterIndex;
  const anchorRect = displayPreview.value.anchorRect;
  const opened = await reader.tryOpenFootnotePreview(link, sourceChapterIndex, { anchorRect });
  if (!opened) {
    close();
    void reader.followEpubLink(href, sourceChapterIndex);
  }
}

function onWindowResize() {
  if (ui.footnotePreview) updatePosition();
}

watch(bodyRef, (el, _, onCleanup) => {
  if (!el) return;
  el.addEventListener('click', onBodyClick);
  onCleanup(() => el.removeEventListener('click', onBodyClick));
}, { flush: 'post' });

onMounted(() => {
  window.addEventListener('resize', onWindowResize);
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', onWindowResize);
});
</script>

<style scoped>
.reader-footnote-layer {
  position: fixed;
  inset: 0;
  z-index: 42;
  pointer-events: none;
}

.reader-footnote-dismiss-backdrop {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  appearance: none;
  cursor: default;
  pointer-events: auto;
}

.reader-footnote-popover {
  position: fixed;
  z-index: 1;
  display: flex;
  flex-direction: column;
  width: min(360px, calc(100vw - 32px));
  max-height: min(300px, calc(100dvh - 48px));
  border: 1px solid color-mix(in oklab, var(--md-reader-ink) 12%, transparent);
  border-radius: 14px;
  background: var(--md-reader-paper);
  color: var(--md-reader-ink);
  box-shadow:
    0 2px 8px -2px color-mix(in oklab, var(--md-shadow-color-soft) 18%, transparent),
    0 14px 36px -14px color-mix(in oklab, var(--md-shadow-color-soft) 36%, transparent);
  overflow: hidden;
  pointer-events: auto;
}

.reader-footnote-popover.is-compact {
  right: 12px;
  bottom: calc(12px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  left: 12px;
  width: auto;
  max-height: min(46dvh, 340px);
  border-radius: 18px;
}

.reader-footnote-body {
  padding: 14px 16px 6px;
  overflow-y: auto;
  overscroll-behavior: contain;
  touch-action: pan-y;
  -webkit-user-select: text;
  user-select: text;
  font-size: 13px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.reader-footnote-body :deep(p) {
  margin: 0;
  text-indent: 0;
}

.reader-footnote-body :deep(p + p) {
  margin-top: 8px;
}

.reader-footnote-body :deep(a[href]) {
  color: var(--md-primary);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.reader-footnote-body :deep(img) {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 8px auto;
  border-radius: 6px;
}

.reader-footnote-footer {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 10px 10px 16px;
  -webkit-user-select: none;
  user-select: none;
}

.reader-footnote-label {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 60%;
  padding: 3px 8px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-reader-ink) 6%, transparent);
  color: var(--md-reader-ink-soft);
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  line-height: 1.2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reader-footnote-jump {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 2px;
  padding: 4px 6px 4px 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--md-primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  transition: background-color var(--md-duration-short) var(--md-ease-emphasized);
}

@media (hover: hover) and (pointer: fine) {
  .reader-footnote-jump:hover {
    background: color-mix(in oklab, var(--md-primary) 10%, transparent);
  }
}

.reader-footnote-jump:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
}

.reader-footnote-enter-active,
.reader-footnote-leave-active {
  transition: opacity 200ms var(--md-ease-emphasized);
}

.reader-footnote-enter-active .reader-footnote-popover,
.reader-footnote-leave-active .reader-footnote-popover {
  transition:
    opacity 200ms var(--md-ease-emphasized),
    transform 200ms var(--md-ease-emphasized);
}

.reader-footnote-enter-from .reader-footnote-popover,
.reader-footnote-leave-to .reader-footnote-popover {
  opacity: 0;
}

.reader-footnote-enter-from .reader-footnote-popover.is-below,
.reader-footnote-leave-to .reader-footnote-popover.is-below {
  transform: translate3d(0, -4px, 0) scale(0.97);
}

.reader-footnote-enter-from .reader-footnote-popover.is-above,
.reader-footnote-leave-to .reader-footnote-popover.is-above {
  transform: translate3d(0, 4px, 0) scale(0.97);
}

.reader-footnote-enter-from .reader-footnote-popover.is-compact,
.reader-footnote-leave-to .reader-footnote-popover.is-compact {
  transform: translate3d(0, 14px, 0);
}

@media (prefers-reduced-motion: reduce) {
  .reader-footnote-enter-active,
  .reader-footnote-leave-active,
  .reader-footnote-enter-active .reader-footnote-popover,
  .reader-footnote-leave-active .reader-footnote-popover,
  .reader-footnote-jump {
    transition: none;
  }
}
</style>
