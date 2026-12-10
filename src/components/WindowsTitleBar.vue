<template>
  <div
    v-if="!ui.fullscreen"
    class="window-controls-win"
    :class="{
      'is-reader-paper': overReaderPaper,
      'is-reader-quiet': quietReaderControls,
      'is-image-preview': !!ui.imagePreview,
      'is-inactive': !windowFocused
    }"
    :data-reader-mode="overReaderPaper ? theme.readerSurfaceMode : undefined"
    role="group"
    :aria-label="t('窗口控制')"
  >
    <button
      type="button"
      class="window-control-btn"
      data-sheet-no-drag
      :title="t('最小化')"
      :aria-label="t('最小化')"
      @click="minimizeWindow"
    >
      <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true" focusable="false">
        <path d="M1 5h8" stroke="currentColor" stroke-width="1" stroke-linecap="round" />
      </svg>
    </button>

    <button
      type="button"
      class="window-control-btn"
      data-sheet-no-drag
      :title="isMaximized ? t('向下还原') : t('最大化')"
      :aria-label="isMaximized ? t('向下还原') : t('最大化')"
      @click="toggleMaximizeWindow"
    >
      <svg v-if="isMaximized" viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true" focusable="false">
        <path d="M3 3V2a.5.5 0 0 1 .5-.5h4.5a.5.5 0 0 1 .5.5v4.5a.5.5 0 0 1-.5.5H7" stroke="currentColor" stroke-width="1" stroke-linecap="round" />
        <rect x="1.5" y="3" width="5.5" height="5.5" rx="0.8" stroke="currentColor" stroke-width="1" />
      </svg>
      <svg v-else viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true" focusable="false">
        <rect x="1.5" y="1.5" width="7" height="7" rx="1" stroke="currentColor" stroke-width="1" />
      </svg>
    </button>

    <button
      type="button"
      class="window-control-btn is-close"
      data-sheet-no-drag
      :title="t('关闭')"
      :aria-label="t('关闭')"
      @click="closeWindow"
    >
      <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true" focusable="false">
        <path d="M1.5 1.5 8.5 8.5M8.5 1.5 1.5 8.5" stroke="currentColor" stroke-width="1.05" stroke-linecap="round" />
      </svg>
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from '../composables/useI18n.ts';
import { useReaderStore } from '../stores/reader.ts';
import { useThemeStore } from '../stores/theme.ts';
import { useUiStore } from '../stores/ui.ts';

type TauriWindowLike = {
  isMaximized?: () => Promise<boolean>;
  minimize?: () => Promise<void>;
  toggleMaximize?: () => Promise<void>;
  close?: () => Promise<void>;
};

const { t } = useI18n();
const ui = useUiStore();
const reader = useReaderStore();
const theme = useThemeStore();

const isMaximized = ref(false);
const windowFocused = ref(typeof document === 'undefined' ? true : document.hasFocus());
let maximizeCheck = 0;

const overReaderPaper = computed(() => !!reader.currentBook && !ui.readerDrawerOpen);
const quietReaderControls = computed(() => overReaderPaper.value && !ui.readerChromeVisible);

function getNativeWindow(): TauriWindowLike | null {
  return window.__TAURI__?.window?.getCurrentWindow?.() ?? null;
}

async function syncMaximized() {
  const win = getNativeWindow();
  if (!win?.isMaximized) return;
  const check = ++maximizeCheck;
  try {
    const maximized = await win.isMaximized();
    if (check === maximizeCheck) isMaximized.value = maximized;
  } catch {
    // 忽略窗口关闭过程中的状态探测异常
  }
}

async function minimizeWindow() {
  try {
    await getNativeWindow()?.minimize?.();
  } catch (err) {
    console.warn('[HOMURA] 最小化窗口失败', err);
  }
}

async function toggleMaximizeWindow() {
  const win = getNativeWindow();
  if (!win?.toggleMaximize) return;
  try {
    await win.toggleMaximize();
    await syncMaximized();
  } catch (err) {
    console.warn('[HOMURA] 切换窗口最大化失败', err);
  }
}

async function closeWindow() {
  try {
    await getNativeWindow()?.close?.();
  } catch (err) {
    console.warn('[HOMURA] 关闭窗口失败', err);
  }
}

function onWindowFocus() {
  windowFocused.value = true;
}

function onWindowBlur() {
  windowFocused.value = false;
}

function onWindowResize() {
  void syncMaximized();
}

onMounted(() => {
  void syncMaximized();
  window.addEventListener('resize', onWindowResize);
  window.addEventListener('focus', onWindowFocus);
  window.addEventListener('blur', onWindowBlur);
});

onBeforeUnmount(() => {
  maximizeCheck++;
  window.removeEventListener('resize', onWindowResize);
  window.removeEventListener('focus', onWindowFocus);
  window.removeEventListener('blur', onWindowBlur);
});
</script>

<style scoped>
.window-controls-win {
  position: fixed;
  top: 0;
  right: 0;
  z-index: 57;
  display: flex;
  align-items: stretch;
  width: var(--homura-win-controls-width);
  height: var(--homura-window-titlebar-inset, 32px);
  color: var(--md-on-surface);
  -webkit-user-select: none;
  user-select: none;
}

.window-controls-win.is-reader-paper {
  color: var(--md-reader-ink, var(--md-on-surface));
}

.window-controls-win.is-reader-paper[data-reader-mode="parchment"] {
  color: var(--md-parchment-ink);
}

.window-controls-win.is-reader-paper[data-reader-mode="green"] {
  color: var(--md-reader-green-ink);
}

.window-controls-win.is-reader-paper[data-reader-mode="blue"] {
  color: var(--md-reader-blue-ink);
}

.window-controls-win.is-image-preview {
  background: color-mix(in oklab, var(--md-surface-high) 76%, transparent);
  border-bottom-left-radius: 12px;
  color: var(--md-on-surface);
  overflow: hidden;
}

.window-control-btn {
  display: grid;
  flex: 1;
  height: 100%;
  place-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: default;
  transition:
    background-color 140ms var(--md-ease-emphasized),
    color 140ms var(--md-ease-emphasized);
}

.window-control-btn svg {
  opacity: 0.84;
  transition: opacity 160ms var(--md-ease-emphasized);
}

.window-controls-win.is-reader-quiet .window-control-btn svg {
  opacity: 0.52;
}

.window-controls-win.is-inactive .window-control-btn svg {
  opacity: 0.45;
}

.window-controls-win.is-reader-quiet:hover .window-control-btn svg,
.window-controls-win.is-reader-quiet:focus-within .window-control-btn svg,
.window-controls-win.is-inactive:hover .window-control-btn svg,
.window-control-btn:hover svg,
.window-control-btn:focus-visible svg {
  opacity: 1;
}

@media (hover: hover) and (pointer: fine) {
  .window-control-btn:hover {
    background: color-mix(in oklab, currentColor 9%, transparent);
  }
  .window-control-btn.is-close:hover {
    background: var(--md-error);
    color: var(--md-on-error);
  }
}

.window-control-btn:active {
  background: color-mix(in oklab, currentColor 14%, transparent);
}

.window-control-btn.is-close:active {
  background: color-mix(in oklab, var(--md-error) 86%, var(--md-on-error));
  color: var(--md-on-error);
}

.window-control-btn:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

@media (prefers-reduced-motion: reduce) {
  .window-control-btn,
  .window-control-btn svg {
    transition: none;
  }
}
</style>
