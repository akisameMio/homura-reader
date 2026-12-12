<template>
  <div
    class="settings-interface-preview"
    :class="{ 'is-thumbnail': thumbnail, 'is-nav-thumbnail': navThumbnail, 'is-auto': mode === 'auto', 'is-frosted': isFrosted }"
    :data-mode="mode === 'auto' ? 'light' : mode || undefined"
    :data-theme="mode ? theme.themeColor : undefined"
    :data-black="black || (mode === 'dark' && theme.pureBlackMode ? 'pure' : mode ? 'standard' : undefined)"
    aria-hidden="true"
  >
    <div class="preview-top">
      <span class="preview-wordmark"></span>
      <span class="preview-actions">
        <i></i>
        <i></i>
      </span>
    </div>

    <div class="preview-feature">
      <div class="preview-cover">
        <i></i>
      </div>
      <div class="preview-copy">
        <i class="is-title"></i>
        <i class="is-sub"></i>
        <span class="preview-progress"><i></i></span>
      </div>
    </div>

    <div class="preview-books">
      <div class="preview-book is-a">
        <span class="preview-book-cover"><i></i></span>
        <span class="preview-book-label"></span>
      </div>
      <div class="preview-book is-b">
        <span class="preview-book-cover"><i></i></span>
        <span class="preview-book-label"></span>
      </div>
      <div class="preview-book is-c">
        <span class="preview-book-cover"><i></i></span>
        <span class="preview-book-label"></span>
      </div>
    </div>

    <div class="preview-chips">
      <span class="preview-chip is-active"><i></i></span>
      <span class="preview-chip"><i></i></span>
      <span class="preview-chip"><i></i></span>
    </div>

    <div class="preview-nav" :class="{ 'is-docked': navStyle === 'docked' }">
      <span class="preview-nav-slot is-active"><i></i></span>
      <span class="preview-nav-slot"><i></i></span>
      <span class="preview-nav-slot"><i></i></span>
      <span class="preview-nav-slot"><i></i></span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useThemeStore } from '../stores/theme.ts';

const theme = useThemeStore();
const props = defineProps({
  mode: { type: String, default: '' },
  thumbnail: { type: Boolean, default: false },
  navThumbnail: { type: Boolean, default: false },
  navStyle: { type: String, default: '' },
  black: { type: String, default: '' },
  material: { type: String, default: '' }
});
const isFrosted = computed(() => (props.material || theme.surfaceMaterial) === 'frosted');
</script>

<style scoped>
.settings-interface-preview {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 178px;
  height: 266px;
  flex: none;
  padding: 13px 11px 46px;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 70%, transparent);
  border-radius: 26px;
  background: var(--md-surface-low);
  box-shadow:
    0 2px 6px -3px color-mix(in oklab, var(--md-shadow-color-soft) 18%, transparent),
    0 14px 28px -18px color-mix(in oklab, var(--md-shadow-color-soft) 28%, transparent);
}

.is-auto {
  background: linear-gradient(125deg, var(--md-canvas-light) 0 49.4%, var(--md-canvas-dark) 50.6% 100%);
}

.is-frosted {
  background:
    radial-gradient(96% 78% at 14% 12%, color-mix(in oklab, var(--md-primary-container) 78%, transparent) 0%, transparent 66%),
    radial-gradient(92% 76% at 88% 26%, color-mix(in oklab, var(--md-tertiary-container) 72%, transparent) 0%, transparent 64%),
    radial-gradient(100% 80% at 54% 92%, color-mix(in oklab, var(--md-secondary-container) 68%, transparent) 0%, transparent 66%),
    var(--md-surface-low);
}

.is-frosted .preview-feature,
.is-frosted .preview-books,
.is-frosted .preview-chip:not(.is-active),
.is-frosted .preview-nav,
.is-frosted .preview-actions i {
  background: color-mix(in oklab, var(--md-surface) 64%, transparent);
  border-color: color-mix(in oklab, var(--md-outline-variant) 52%, transparent);
}

/* 顶部栏 */
.preview-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  padding-inline: 2px;
}

.preview-wordmark {
  display: block;
  width: 42px;
  height: 5px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-on-surface) 78%, transparent);
}

.preview-actions {
  display: flex;
  align-items: center;
  gap: 5px;
}

.preview-actions i {
  display: block;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: var(--md-surface);
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}

/* 继续阅读卡片 */
.preview-feature {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  border-radius: 14px;
  background: var(--md-surface);
}

.preview-cover {
  position: relative;
  width: 34px;
  height: 46px;
  flex: none;
  overflow: hidden;
  border-radius: 5px 7px 7px 5px;
  background: linear-gradient(
    155deg,
    var(--md-primary-container) 0%,
    color-mix(in oklab, var(--md-primary) 24%, var(--md-primary-container)) 100%
  );
  border-left: 2px solid color-mix(in oklab, var(--md-primary) 55%, transparent);
}

.preview-cover i {
  position: absolute;
  top: 8px;
  left: 5px;
  right: 6px;
  height: 3px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-on-primary-container) 28%, transparent);
}

.preview-copy {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 6px;
}

.preview-copy > i {
  display: block;
  height: 4px;
  border-radius: 999px;
}

.preview-copy > i.is-title {
  width: 78%;
  background: color-mix(in oklab, var(--md-on-surface) 72%, transparent);
}

.preview-copy > i.is-sub {
  width: 52%;
  height: 3px;
  background: color-mix(in oklab, var(--md-outline-variant) 95%, transparent);
}

.preview-progress {
  display: block;
  width: 100%;
  height: 3px;
  margin-top: 3px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--md-surface-highest);
}

.preview-progress i {
  display: block;
  width: 64%;
  height: 100%;
  border-radius: inherit;
  background: var(--md-primary);
}

/* 书架三本竖版封面 */
.preview-books {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 10px;
  padding: 9px 8px 8px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  border-radius: 14px;
  background: var(--md-surface);
}

.preview-book {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.preview-book-cover {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
  overflow: hidden;
  border-radius: 4px 6px 6px 4px;
  border-left: 2px solid color-mix(in oklab, var(--md-outline) 26%, transparent);
}

.preview-book-cover i {
  position: absolute;
  top: 7px;
  left: 5px;
  right: 7px;
  height: 2.5px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-surface) 68%, transparent);
}

.preview-book.is-a .preview-book-cover {
  background: color-mix(in oklab, var(--md-primary-container) 82%, var(--md-surface-container));
  border-left-color: color-mix(in oklab, var(--md-primary) 50%, transparent);
}

.preview-book.is-b .preview-book-cover {
  background: color-mix(in oklab, var(--md-secondary-container) 85%, var(--md-surface-container));
  border-left-color: color-mix(in oklab, var(--md-secondary) 42%, transparent);
}

.preview-book.is-c .preview-book-cover {
  background: color-mix(in oklab, var(--md-tertiary-container) 85%, var(--md-surface-container));
  border-left-color: color-mix(in oklab, var(--md-tertiary) 42%, transparent);
}

.preview-book-label {
  display: block;
  width: 72%;
  height: 2.5px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 85%, transparent);
}

.preview-book.is-b .preview-book-label {
  width: 58%;
}

/* 快捷筛选胶囊行 */
.preview-chips {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 10px;
}

.preview-chip {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  height: 20px;
  padding-inline: 6px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  border-radius: 999px;
  background: var(--md-surface);
}

.preview-chip i {
  display: block;
  width: 62%;
  height: 3px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 90%, transparent);
}

.preview-chip.is-active {
  border-color: transparent;
  background: var(--md-secondary-container);
}

.preview-chip.is-active i {
  width: 68%;
  background: var(--md-primary);
}

/* 底部导航栏（与上方内容零重叠） */
.preview-nav {
  position: absolute;
  bottom: 10px;
  left: 11px;
  right: 11px;
  display: flex;
  align-items: center;
  justify-content: space-around;
  height: 28px;
  padding: 0 4px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 48%, transparent);
  border-radius: 999px;
  background: var(--md-surface);
  box-shadow: 0 4px 12px -4px color-mix(in oklab, var(--md-shadow-color-soft) 18%, transparent);
}

.preview-nav-slot {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  max-width: 34px;
  height: 20px;
  border-radius: 999px;
}

.preview-nav-slot i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: color-mix(in oklab, var(--md-on-surface-variant) 68%, transparent);
}

.preview-nav-slot.is-active {
  background: var(--md-secondary-container);
}

.preview-nav-slot.is-active i {
  width: 12px;
  height: 5px;
  border-radius: 999px;
  background: var(--md-primary);
}

.preview-nav.is-docked {
  bottom: 0;
  left: 0;
  right: 0;
  height: 32px;
  padding: 0 8px;
  border: 0;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  border-radius: 0;
  box-shadow: none;
}

.preview-nav.is-docked .preview-nav-slot {
  max-width: 28px;
  height: 16px;
}

.preview-nav.is-docked .preview-nav-slot i {
  width: 6px;
  height: 6px;
}

.preview-nav.is-docked .preview-nav-slot.is-active i {
  width: 11px;
  height: 4px;
}

/* 缩略图模式（表面模式 / 纯黑模式列表项，48×34 紧凑横版） */
.is-thumbnail {
  width: 48px;
  height: 34px;
  padding: 4px;
  border-radius: 9px;
  box-shadow: none;
}

.is-thumbnail .preview-top {
  display: none;
}

.is-thumbnail .preview-feature {
  gap: 3px;
  padding: 3px;
  border-radius: 4px;
}

.is-thumbnail .preview-cover {
  width: 9px;
  height: 10px;
  border-radius: 2px;
  border-left-width: 1px;
}

.is-thumbnail .preview-cover i,
.is-thumbnail .preview-progress {
  display: none;
}

.is-thumbnail .preview-copy {
  gap: 2.5px;
}

.is-thumbnail .preview-copy > i.is-title {
  height: 2px;
}

.is-thumbnail .preview-copy > i.is-sub {
  height: 1.5px;
}

.is-thumbnail .preview-books {
  gap: 2.5px;
  margin-top: 3px;
  padding: 2.5px;
  border-radius: 4px;
}

.is-thumbnail .preview-book-cover {
  aspect-ratio: auto;
  height: 6px;
  border-radius: 2px;
  border-left-width: 1px;
}

.is-thumbnail .preview-book-cover i,
.is-thumbnail .preview-book-label,
.is-thumbnail .preview-chips,
.is-thumbnail .preview-nav {
  display: none;
}

/* 导航栏样式缩略图（悬浮胶囊 vs 标准底栏，48×34 紧凑横版） */
.is-nav-thumbnail {
  width: 48px;
  height: 34px;
  padding: 4px 4px 0;
  border-radius: 9px;
  box-shadow: none;
}

.is-nav-thumbnail .preview-top,
.is-nav-thumbnail .preview-feature,
.is-nav-thumbnail .preview-chips,
.is-nav-thumbnail .preview-book-label,
.is-nav-thumbnail .preview-book-cover i {
  display: none;
}

.is-nav-thumbnail .preview-books {
  gap: 2.5px;
  margin-top: 0;
  padding: 3px;
  border-radius: 4px;
}

.is-nav-thumbnail .preview-book-cover {
  aspect-ratio: auto;
  height: 8px;
  border-radius: 2px;
  border-left-width: 1px;
}

.is-nav-thumbnail .preview-nav {
  bottom: 3px;
  left: 4px;
  right: 4px;
  height: 11px;
  padding: 0 2px;
}

.is-nav-thumbnail .preview-nav-slot {
  max-width: 10px;
  height: 7px;
}

.is-nav-thumbnail .preview-nav-slot i {
  width: 3px;
  height: 3px;
}

.is-nav-thumbnail .preview-nav-slot.is-active i {
  width: 5px;
  height: 2.5px;
}

.is-nav-thumbnail .preview-nav.is-docked {
  bottom: 0;
  left: 0;
  right: 0;
  height: 13px;
  padding: 0 3px;
}

.is-nav-thumbnail .preview-nav.is-docked .preview-nav-slot {
  max-width: 10px;
  height: 7px;
}
</style>
