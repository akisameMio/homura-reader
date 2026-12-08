import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { createPinia, setActivePinia, disposePinia } from 'pinia';

test('Android 系统栏与原生底色跟随书架、纸面和预览，冷启动颜色沿用全局设置', async () => {
  const boot = readFileSync(new URL('../public/homura-boot.js', import.meta.url), 'utf8');
  const dom = new JSDOM('<meta id="homuraThemeColor">', { url: 'http://tauri.localhost/', runScripts: 'outside-only' });
  const { window } = dom;
  Object.defineProperty(window.navigator, 'userAgent', { value: 'Android' });
  const original = Object.getOwnPropertyDescriptors(globalThis);
  const globals = {
    window, navigator: window.navigator, document: window.document,
    localStorage: window.localStorage, requestAnimationFrame: () => 0,
    getComputedStyle: window.getComputedStyle.bind(window)
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const calls = [];
  const systemColors = { matches: true, addEventListener() {}, removeEventListener() {} };
  window.matchMedia = () => systemColors;
  window.__TAURI__ = {
    core: { invoke: async (command, appearance) => calls.push([command, appearance]) },
    window: { getCurrentWindow: () => assert.fail('Android 应使用系统栏插件同步底色') }
  };
  const pinia = createPinia();
  setActivePinia(pinia);
  try {
    const root = document.documentElement;
    root.style.setProperty('--md-parchment-paper', '#F4E8D3');
    root.style.setProperty('--md-reader-green-paper', '#E8F0E1');
    localStorage.setItem('homura_surface_mode', 'dark');
    window.eval(boot);
    assert.equal(root.hasAttribute('data-android-webview'), true);
    assert.equal(root.dataset.mode, 'dark');

    const { useThemeStore } = await import('../src/stores/theme.ts');
    const theme = useThemeStore();
    theme.setSurfaceMode('dark', true);
    theme.setPureBlackMode(true);
    theme.setReaderSurfaceMode('parchment');
    theme.setReaderLoadingActive(true);
    theme.setReaderActive(true);
    theme.setReaderLoadingActive(false);
    theme.setReaderSurfaceMode('green');
    root.style.setProperty('--md-shadow-color', '#111827');
    theme.setReaderImagePreviewActive(true);
    theme.setReaderImagePreviewActive(false);
    theme.setReaderActive(false);
    theme.setSurfaceMode('auto', true);
    theme.setSurfaceMode('light', true);

    assert.ok(calls.every(([command]) => command === 'plugin:android-system-bars|setAppearance'));
    assert.deepEqual(calls.map(([, appearance]) => appearance), [
      { dark: true, backgroundColor: '#0F1115', startupBackgroundColor: '#0F1115', startupPureBlack: false },
      { dark: true, backgroundColor: '#000000', startupBackgroundColor: '#000000', startupPureBlack: false },
      { dark: false, backgroundColor: '#F4E8D3', startupBackgroundColor: '#000000', startupPureBlack: false },
      { dark: false, backgroundColor: '#E8F0E1', startupBackgroundColor: '#000000', startupPureBlack: false },
      { dark: true, backgroundColor: '#111827', startupBackgroundColor: '#000000', startupPureBlack: false },
      { dark: false, backgroundColor: '#E8F0E1', startupBackgroundColor: '#000000', startupPureBlack: false },
      { dark: true, backgroundColor: '#000000', startupBackgroundColor: '#000000', startupPureBlack: false },
      { dark: true, backgroundColor: '#000000', startupBackgroundColor: null, startupPureBlack: true },
      { dark: false, backgroundColor: '#F8FAFC', startupBackgroundColor: '#F8FAFC', startupPureBlack: false },
    ]);
  } finally {
    disposePinia(pinia);
    window.close();
    for (const key of Object.keys(globals)) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key]);
      else delete globalThis[key];
    }
  }
});
