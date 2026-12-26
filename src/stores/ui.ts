/* ============================================================================
   HOMURA · 阅读器界面状态
   ----------------------------------------------------------------------------
   顶部/底部工具栏的自动隐藏、设置抽屉与目录抽屉的开关。
   ========================================================================== */

import { defineStore } from 'pinia';
import { ref, shallowRef, computed } from 'vue';
import { isAndroid } from '../services/platform.ts';
import type { ReaderImagePreviewTarget } from '../services/readerImagePreview.ts';
import type { ReaderFootnotePreview } from '../services/epubFootnotes.ts';
import type { SettingsSection } from '../services/settingsSectionHistory.ts';

const AUTO_HIDE_DELAY = 2200;

export const useUiStore = defineStore('ui', () => {
  const readerChromeVisible = ref(false);
  const readerChromeEngaged = ref(false);
  const settingsOpen = ref(false);
  const tocOpen = ref(false);
  const ttsOpen = ref(false);
  const ttsDrawerPage = ref<'main' | 'providers' | 'voices'>('main');
  // 字体浮层：贴顶栏的小菜单，打开期间等同抽屉，钉住工具栏并收起箭头
  const fontMenuOpen = ref(false);
  const fontMenuFromSettings = ref(false);
  const fontMenuTab = ref<'cjk' | 'latin'>('cjk');
  const readerBookDetailOpen = ref(false);
  const pendingReadingDefaultsTab = ref<'typography' | 'appearance' | null>(null);
  const pendingSettingsSection = ref<SettingsSection | null>(null);
  const imagePreview = shallowRef<ReaderImagePreviewTarget | null>(null);
  const imagePreviewClosing = ref(false);
  const imagePreviewChromeMorph = ref<'idle' | 'opening' | 'closing'>('idle');
  const footnotePreview = shallowRef<ReaderFootnotePreview | null>(null);
  // 拖动阅读滑条等连续操作期间钉住工具栏，避免 2.2 秒自动隐藏打断手指
  const chromePinned = ref(false);
  const readerDrawerOpen = computed(() => settingsOpen.value || tocOpen.value || ttsOpen.value || fontMenuOpen.value || readerBookDetailOpen.value || !!imagePreview.value);
  const fullscreen = ref(false);
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let fullscreenBusy = false;
  let closeReaderBookDetailHandler: (() => void) | null = null;

  function clearHideTimer() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  // 唤出工具栏：桌面端 2.2 秒无操作自动淡出；安卓端不按时间自动隐藏，仅由点击或滑动手势收起。
  function showChrome() {
    readerChromeEngaged.value = true;
    readerChromeVisible.value = true;
    clearHideTimer();
    if (!isAndroid && !readerDrawerOpen.value && !chromePinned.value) {
      hideTimer = setTimeout(() => {
        readerChromeVisible.value = false;
        hideTimer = null;
      }, AUTO_HIDE_DELAY);
    }
  }

  function hideChrome() {
    if (chromePinned.value) return;
    clearHideTimer();
    if (!readerDrawerOpen.value) readerChromeVisible.value = false;
  }

  function pinChrome() {
    chromePinned.value = true;
    readerChromeVisible.value = true;
    clearHideTimer();
  }

  function unpinChrome() {
    chromePinned.value = false;
    showChrome();
  }

  function toggleChrome() {
    if (readerChromeVisible.value) hideChrome();
    else showChrome();
  }

  function openSettings(returningFromFontMenu = false) {
    footnotePreview.value = null;
    fontMenuFromSettings.value = returningFromFontMenu;
    fontMenuOpen.value = false;
    settingsOpen.value = true;
    tocOpen.value = false;
    ttsOpen.value = false;
    clearHideTimer();
    readerChromeVisible.value = true;
  }

  function closeSettings() {
    settingsOpen.value = false;
    fontMenuOpen.value = false;
    fontMenuFromSettings.value = false;
    showChrome();
  }

  function openToc() {
    footnotePreview.value = null;
    fontMenuOpen.value = false;
    tocOpen.value = true;
    settingsOpen.value = false;
    ttsOpen.value = false;
    clearHideTimer();
    readerChromeVisible.value = true;
  }

  function closeToc() {
    tocOpen.value = false;
    showChrome();
  }

  function openTts(initialPage: 'main' | 'providers' | 'voices' = 'main') {
    footnotePreview.value = null;
    fontMenuOpen.value = false;
    fontMenuFromSettings.value = false;
    settingsOpen.value = false;
    tocOpen.value = false;
    ttsDrawerPage.value = initialPage;
    ttsOpen.value = true;
    clearHideTimer();
    readerChromeVisible.value = true;
  }

  function closeTts() {
    ttsOpen.value = false;
    ttsDrawerPage.value = 'main';
    showChrome();
  }

  function toggleTts() {
    if (ttsOpen.value) closeTts();
    else openTts('main');
  }

  // 字体抽屉与其他阅读抽屉互斥，打开时钉住工具栏。
  function openFontMenu(tab?: 'cjk' | 'latin') {
    footnotePreview.value = null;
    if (tab) fontMenuTab.value = tab;
    fontMenuFromSettings.value = false;
    settingsOpen.value = false;
    tocOpen.value = false;
    ttsOpen.value = false;
    fontMenuOpen.value = true;
    clearHideTimer();
    readerChromeVisible.value = true;
  }

  function openFontMenuFromSettings() {
    footnotePreview.value = null;
    fontMenuFromSettings.value = true;
    fontMenuOpen.value = true;
    settingsOpen.value = true;
    tocOpen.value = false;
    ttsOpen.value = false;
    clearHideTimer();
    readerChromeVisible.value = true;
  }

  function returnToSettingsFromFontMenu() {
    if (fontMenuOpen.value && fontMenuFromSettings.value) {
      fontMenuOpen.value = false;
      settingsOpen.value = true;
    }
  }

  function closeFontMenu() {
    if (fontMenuOpen.value && fontMenuFromSettings.value) {
      returnToSettingsFromFontMenu();
      return;
    }
    fontMenuOpen.value = false;
    fontMenuFromSettings.value = false;
    showChrome();
  }

  function toggleFontMenu() {
    if (fontMenuOpen.value) closeFontMenu();
    else openFontMenu();
  }

  function openImagePreview(target: ReaderImagePreviewTarget) {
    if (imagePreview.value) return;
    footnotePreview.value = null;
    imagePreviewChromeMorph.value = readerChromeVisible.value ? 'opening' : 'idle';
    settingsOpen.value = false;
    tocOpen.value = false;
    ttsOpen.value = false;
    fontMenuOpen.value = false;
    readerChromeVisible.value = false;
    clearHideTimer();
    imagePreview.value = target;
  }

  function openFootnotePreview(preview: ReaderFootnotePreview) {
    settingsOpen.value = false;
    tocOpen.value = false;
    ttsOpen.value = false;
    fontMenuOpen.value = false;
    footnotePreview.value = preview;
  }

  function closeFootnotePreview() {
    footnotePreview.value = null;
  }

  function revealChromeFromImagePreview() {
    imagePreviewChromeMorph.value = 'closing';
    showChrome();
  }

  function clearImagePreviewChromeMorph() {
    imagePreviewChromeMorph.value = 'idle';
  }

  function closeImagePreview() {
    if (imagePreview.value) imagePreviewClosing.value = true;
  }

  function clearImagePreview() {
    imagePreview.value = null;
    imagePreviewClosing.value = false;
  }

  function openReaderBookDetail() {
    footnotePreview.value = null;
    settingsOpen.value = false;
    tocOpen.value = false;
    ttsOpen.value = false;
    fontMenuOpen.value = false;
    fontMenuFromSettings.value = false;
    readerBookDetailOpen.value = true;
    clearHideTimer();
    readerChromeVisible.value = true;
  }

  function closeReaderBookDetail() {
    if (closeReaderBookDetailHandler) {
      closeReaderBookDetailHandler();
      return;
    }
    readerBookDetailOpen.value = false;
    showChrome();
  }

  function markReaderBookDetailClosed() {
    if (!readerBookDetailOpen.value) return;
    readerBookDetailOpen.value = false;
    showChrome();
  }

  function setCloseReaderBookDetailHandler(handler: (() => void) | null) {
    closeReaderBookDetailHandler = handler;
  }

  function clearDrawersForSettingsJump() {
    footnotePreview.value = null;
    fontMenuOpen.value = false;
    fontMenuFromSettings.value = false;
    settingsOpen.value = false;
    tocOpen.value = false;
    ttsOpen.value = false;
    clearHideTimer();
  }

  function requestReadingDefaults(tab: 'typography' | 'appearance') {
    clearDrawersForSettingsJump();
    pendingReadingDefaultsTab.value = tab;
  }

  function consumeReadingDefaultsTab() {
    const tab = pendingReadingDefaultsTab.value;
    pendingReadingDefaultsTab.value = null;
    return tab;
  }

  function requestSettingsSection(section: SettingsSection) {
    clearDrawersForSettingsJump();
    pendingSettingsSection.value = section;
  }

  function consumeSettingsSection() {
    const section = pendingSettingsSection.value;
    pendingSettingsSection.value = null;
    return section;
  }

  function resetReaderUi() {
    clearImagePreview();
    footnotePreview.value = null;
    imagePreviewChromeMorph.value = 'idle';
    fontMenuOpen.value = false;
    fontMenuFromSettings.value = false;
    readerBookDetailOpen.value = false;
    chromePinned.value = false;
    clearHideTimer();
    settingsOpen.value = false;
    tocOpen.value = false;
    ttsOpen.value = false;
    readerChromeVisible.value = false;
    readerChromeEngaged.value = false;
  }

  // 全屏：Tauri 下走原生窗口全屏（WebView2 不接管网页全屏），浏览器调试环境回退 Fullscreen API
  async function toggleFullscreen() {
    const tauriWindow = window.__TAURI__ && window.__TAURI__.window;
    if (tauriWindow && typeof tauriWindow.getCurrentWindow === 'function') {
      if (fullscreenBusy) return;
      fullscreenBusy = true;
      try {
        const win = tauriWindow.getCurrentWindow();
        const next = !(await win.isFullscreen());
        await win.setFullscreen(next);
        fullscreen.value = next;
      } catch (err) {
        console.warn('[HOMURA] 切换全屏失败', err);
      } finally {
        fullscreenBusy = false;
      }
      return;
    }
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    } else {
      await document.documentElement.requestFullscreen().catch(() => {});
    }
    fullscreen.value = !!document.fullscreenElement;
  }

  // 浏览器内 Esc 退出全屏时同步图标状态
  document.addEventListener('fullscreenchange', () => {
    fullscreen.value = !!document.fullscreenElement;
  });

  return {
    readerChromeVisible,
    readerChromeEngaged,
    settingsOpen,
    tocOpen,
    ttsOpen,
    ttsDrawerPage,
    readerDrawerOpen,
    fontMenuOpen,
    fontMenuFromSettings,
    fontMenuTab,
    openFontMenu,
    openFontMenuFromSettings,
    returnToSettingsFromFontMenu,
    closeFontMenu,
    toggleFontMenu,
    readerBookDetailOpen,
    pendingReadingDefaultsTab,
    requestReadingDefaults,
    consumeReadingDefaultsTab,
    pendingSettingsSection,
    requestSettingsSection,
    consumeSettingsSection,
    openReaderBookDetail,
    closeReaderBookDetail,
    markReaderBookDetailClosed,
    setCloseReaderBookDetailHandler,
    imagePreview,
    imagePreviewClosing,
    imagePreviewChromeMorph,
    footnotePreview,
    openImagePreview,
    closeImagePreview,
    clearImagePreview,
    revealChromeFromImagePreview,
    clearImagePreviewChromeMorph,
    openFootnotePreview,
    closeFootnotePreview,
    fullscreen,
    showChrome,
    hideChrome,
    toggleChrome,
    pinChrome,
    unpinChrome,
    openSettings,
    closeSettings,
    openToc,
    closeToc,
    openTts,
    closeTts,
    toggleTts,
    resetReaderUi,
    toggleFullscreen
  };
});
