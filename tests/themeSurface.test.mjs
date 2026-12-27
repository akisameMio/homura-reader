import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { createPinia, setActivePinia, disposePinia } from 'pinia';
import { BACKGROUND_KEY } from '../src/services/backgroundStorage.ts';
import { useThemeStore } from '../src/stores/theme.ts';

const bootScript = readFileSync(new URL('../public/homura-boot.js', import.meta.url), 'utf8');
const tokens = readFileSync(new URL('../src/assets/styles/tokens.css', import.meta.url), 'utf8');
const paperColors = Object.fromEntries(['--md-parchment-paper', '--md-reader-green-paper'].map(token => [token, tokens.match(new RegExp(`${token}:\\s*([^;]+);`))[1]]));

async function fixture(run, { saved = {}, dark = false, reduced = true } = {}) {
  const dom = new JSDOM('<!doctype html><html data-mode="light"><head><meta id="homuraThemeColor" content="#F9F7FF"></head><body></body></html>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const names = ['window', 'document', 'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const previous = new Map(names.map(name => [name, globalThis[name]]));
  let listener = null;
  let frame = 0;
  const media = {
    matches: dark,
    addEventListener(_name, callback) { listener = callback; },
    removeEventListener() { listener = null; }
  };
  dom.window.matchMedia = query => query.includes('prefers-reduced-motion') ? { matches: reduced } : media;
  Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: () => ++frame, cancelAnimationFrame() {}
  });
  for (const [token, color] of Object.entries(paperColors)) document.documentElement.style.setProperty(token, color);
  const chrome = [];
  window.__TAURI__ = { window: { getCurrentWindow: () => ({
    setTheme: async value => { chrome.push(['theme', value]); },
    setBackgroundColor: async value => { chrome.push(['canvas', value]); }
  }) } };
  for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
  const pinia = createPinia();
  setActivePinia(pinia);
  try {
    await run({ theme: useThemeStore(), chrome, boot: () => dom.window.eval(bootScript), systemDark(value) { media.matches = value; listener?.(); } });
  } finally {
    disposePinia(pinia);
    dom.window.close();
    for (const [name, value] of previous) {
      if (value === undefined) delete globalThis[name]; else globalThis[name] = value;
    }
  }
}

test('纯黑偏好持久化但不改变白昼和主题色，夜间同步窗口与地址栏底色', () => fixture(({ theme, chrome }) => {
  theme.setThemeColor('green');
  assert.equal(document.getElementById('homuraThemeColor').content, '#F2FCF2');
  assert.deepEqual(chrome.at(-1), ['canvas', '#F2FCF2']);
  theme.setPureBlackMode(true);
  assert.equal(localStorage.getItem('homura_pure_black'), 'true');
  assert.equal(theme.surfaceMode, 'light');
  assert.equal(document.getElementById('homuraThemeColor').content, '#F2FCF2');
  assert.deepEqual(chrome.at(-1), ['canvas', '#F2FCF2']);
  theme.setSurfaceMode('dark');
  assert.equal(document.documentElement.dataset.black, 'pure');
  assert.equal(document.documentElement.dataset.mode, 'dark');
  assert.equal(document.documentElement.dataset.theme, 'green');
  assert.equal(document.getElementById('homuraThemeColor').content, '#000000');
  assert.deepEqual(chrome.at(-1), ['canvas', '#000000']);
  theme.setPureBlackMode(false);
  assert.equal(localStorage.getItem('homura_pure_black'), 'false');
  assert.equal(document.documentElement.dataset.black, 'standard');
  assert.equal(document.getElementById('homuraThemeColor').content, '#101110');
  assert.deepEqual(chrome.at(-1), ['canvas', '#101110']);
}));

test('跟随系统进入夜间时应用纯黑，返回白昼仍保留纯黑偏好', () => fixture(({ theme, systemDark, chrome }) => {
  assert.equal(theme.pureBlackMode, true);
  theme.setSurfaceMode('auto');
  assert.equal(document.documentElement.dataset.mode, 'light');
  systemDark(true);
  assert.equal(theme.effectiveSurfaceMode, 'dark');
  assert.deepEqual(chrome.at(-1), ['canvas', '#000000']);
  systemDark(false);
  assert.equal(document.documentElement.dataset.mode, 'light');
  assert.equal(theme.pureBlackMode, true);
  assert.equal(document.getElementById('homuraThemeColor').content, '#F9F7FF');
}, { saved: { homura_pure_black: 'true' } }));

test('启动引导在 Vue 加载前恢复纯黑，并与设置 Store 保持一致', async () => {
  for (const [mode, dark, expected] of [['dark', false, '#000000'], ['auto', true, '#000000'], ['auto', false, '#F9F7FF'], ['light', true, '#F9F7FF']]) {
    await fixture(({ theme, boot }) => {
      boot();
      const before = document.getElementById('homuraThemeColor').content;
      assert.equal(before, expected);
      assert.equal(document.documentElement.style.getPropertyValue('--homura-splash-bg'), expected);
      assert.equal(document.documentElement.dataset.black, 'pure');
      theme.setSurfaceMode(mode, true);
      assert.equal(document.getElementById('homuraThemeColor').content, before);
    }, { saved: { homura_pure_black: 'true', homura_surface_mode: mode }, dark });
  }
});

test('没有或无效的纯黑偏好沿用标准夜间模式', async () => {
  for (const saved of [{}, { homura_pure_black: 'invalid' }]) {
    await fixture(({ theme, boot }) => {
      boot();
      assert.equal(theme.pureBlackMode, false);
      theme.setSurfaceMode('dark', true);
      assert.equal(document.documentElement.dataset.black, 'standard');
      assert.equal(document.getElementById('homuraThemeColor').content, '#111112');
    }, { saved });
  }
});

test('纯黑切换在圆形展开动画开始时同步原生底色，连续切换只保留一个遮罩', () => fixture(({ theme, chrome }) => {
  theme.setSurfaceMode('dark', true);
  theme.setPureBlackMode(true, { x: 20, y: 30 });
  assert.equal(document.querySelectorAll('.surface-reveal').length, 1);
  assert.equal(document.documentElement.dataset.black, 'pure');
  assert.deepEqual(chrome.at(-1), ['canvas', '#000000']);
  theme.setPureBlackMode(false, { x: 40, y: 60 });
  assert.equal(document.querySelectorAll('.surface-reveal').length, 1);
  assert.equal(document.documentElement.dataset.black, 'standard');
  assert.deepEqual(chrome.at(-1), ['canvas', '#111112']);
}, { reduced: false }));

test('进入阅读时标题栏立即跟随羊皮纸和护眼绿，退出恢复原有纯黑外观', async () => {
  for (const [paper, token] of [['parchment', '--md-parchment-paper'], ['green', '--md-reader-green-paper']]) {
    await fixture(({ theme, chrome }) => {
      theme.setSurfaceMode('dark', true);
      theme.setPureBlackMode(true);
      theme.setReaderSurfaceMode(paper);
      assert.deepEqual(chrome.at(-1), ['canvas', '#000000']);
      theme.setReaderActive(true);
      assert.deepEqual(chrome.slice(-2), [['theme', 'light'], ['canvas', paperColors[token]]]);
      assert.equal(document.getElementById('homuraThemeColor').content, paperColors[token]);
      assert.equal(theme.surfaceMode, 'dark');
      assert.equal(theme.pureBlackMode, true);
      theme.setReaderActive(false);
      assert.deepEqual(chrome.slice(-2), [['theme', 'dark'], ['canvas', '#000000']]);
      assert.equal(document.getElementById('homuraThemeColor').content, '#000000');
      assert.equal(localStorage.getItem('homura_reader_surface_mode'), paper);
    });
  }
});

test('阅读中切换纸面、全局表面或纯黑偏好，原生背景始终跟随当前可见纸面', () => fixture(({ theme, chrome }) => {
  theme.setReaderActive(true);
  theme.setReaderSurfaceMode('parchment');
  theme.setSurfaceMode('dark');
  assert.deepEqual(chrome.slice(-2), [['theme', 'light'], ['canvas', paperColors['--md-parchment-paper']]]);
  theme.setPureBlackMode(true);
  assert.deepEqual(chrome.at(-1), ['canvas', paperColors['--md-parchment-paper']]);
  theme.setReaderSurfaceMode('green');
  assert.deepEqual(chrome.at(-1), ['canvas', paperColors['--md-reader-green-paper']]);
  theme.setReaderSurfaceMode('settings');
  assert.deepEqual(chrome.slice(-2), [['theme', 'dark'], ['canvas', '#000000']]);
  assert.equal(document.getElementById('homuraThemeColor').content, '#000000');
  theme.setPureBlackMode(false);
  assert.deepEqual(chrome.at(-1), ['canvas', '#111112']);
}, { reduced: false }));

test('恢复独立阅读纸面后系统深浅色变化不覆盖标题栏，退出再同步系统外观', () => fixture(({ theme, chrome, systemDark }) => {
  theme.setSurfaceMode('auto', true);
  theme.setReaderActive(true);
  systemDark(true);
  assert.equal(theme.effectiveSurfaceMode, 'dark');
  assert.deepEqual(chrome.slice(-2), [['theme', 'light'], ['canvas', paperColors['--md-reader-green-paper']]]);
  theme.setReaderActive(false);
  assert.deepEqual(chrome.slice(-2), [['theme', null], ['canvas', '#111112']]);
  systemDark(false);
  assert.deepEqual(chrome.at(-1), ['canvas', '#F9F7FF']);
}, { saved: { homura_reader_surface_mode: 'green' } }));

test('桌面端从固定浅色切回跟随系统时解除窗口主题锁定并实时同步系统深浅色', async () => {
  const dom = new JSDOM('<!doctype html><html data-mode="light"><head><meta id="homuraThemeColor" content="#F9F7FF"></head><body></body></html>', { url: 'http://localhost/' });
  const names = ['window', 'document', 'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const previous = new Map(names.map(name => [name, globalThis[name]]));
  let osDark = true;
  let pinnedTheme = null;
  let mediaListener = null;
  let themeChangedListener = null;
  let frame = 0;
  const media = {
    get matches() {
      return pinnedTheme === null ? osDark : pinnedTheme === 'dark';
    },
    addEventListener(_name, callback) { mediaListener = callback; },
    removeEventListener() { mediaListener = null; }
  };
  dom.window.matchMedia = query => query.includes('prefers-reduced-motion') ? { matches: false } : media;
  Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: () => ++frame, cancelAnimationFrame() {}
  });
  for (const [token, color] of Object.entries(paperColors)) document.documentElement.style.setProperty(token, color);
  const chrome = [];
  window.__TAURI__ = {
    window: {
      getCurrentWindow: () => ({
        theme: async () => (pinnedTheme ?? (osDark ? 'dark' : 'light')),
        setTheme: async value => {
          chrome.push(['theme', value]);
          const prevMatches = media.matches;
          pinnedTheme = value;
          if (media.matches !== prevMatches) mediaListener?.();
        },
        setBackgroundColor: async value => { chrome.push(['canvas', value]); },
        onThemeChanged: async handler => {
          themeChangedListener = handler;
          return () => { themeChangedListener = null; };
        }
      })
    }
  };
  const pinia = createPinia();
  setActivePinia(pinia);
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  try {
    const theme = useThemeStore();
    theme.setSurfaceMode('light', true);
    await flush();
    assert.equal(theme.effectiveSurfaceMode, 'light');
    assert.equal(document.documentElement.dataset.mode, 'light');

    // 系统当前为深色，切到「跟随系统」后应解除锁定并立即切换为深色且保留展开遮罩
    theme.setSurfaceMode('auto', false, { x: 24, y: 36 });
    await flush();
    assert.equal(pinnedTheme, null);
    assert.equal(theme.effectiveSurfaceMode, 'dark');
    assert.equal(document.documentElement.dataset.mode, 'dark');
    assert.equal(document.querySelectorAll('.surface-reveal').length, 1);
    assert.deepEqual(chrome.slice(-2), [['theme', null], ['canvas', '#111112']]);

    // 处于「跟随系统」时阅读独立纸面会临时锁定浅色标题栏，但不污染系统偏好；退出后恢复跟随系统
    theme.setReaderSurfaceMode('parchment');
    theme.setReaderActive(true);
    await flush();
    assert.equal(pinnedTheme, 'light');
    assert.equal(theme.effectiveSurfaceMode, 'dark');
    theme.setReaderActive(false);
    await flush();
    assert.equal(pinnedTheme, null);
    assert.equal(theme.effectiveSurfaceMode, 'dark');

    // 保持「跟随系统」时，系统切换为浅色应通过原生事件实时生效
    osDark = false;
    themeChangedListener?.({ payload: 'light' });
    await flush();
    assert.equal(theme.effectiveSurfaceMode, 'light');
    assert.equal(document.documentElement.dataset.mode, 'light');
    assert.deepEqual(chrome.slice(-2), [['theme', null], ['canvas', '#F9F7FF']]);
  } finally {
    disposePinia(pinia);
    dom.window.close();
    for (const [name, value] of previous) {
      if (value === undefined) delete globalThis[name]; else globalThis[name] = value;
    }
  }
});

test('底部导航栏样式默认悬浮胶囊，无效值忽略，合法切换持久化并在新建 Store 时恢复', async () => {
  await fixture(({ theme }) => {
    assert.equal(theme.mobileNavStyle, 'floating');
    theme.setMobileNavStyle('invalid');
    assert.equal(theme.mobileNavStyle, 'floating');
    assert.equal(localStorage.getItem('homura_mobile_nav_style'), null);
    theme.setMobileNavStyle('docked');
    assert.equal(theme.mobileNavStyle, 'docked');
    assert.equal(localStorage.getItem('homura_mobile_nav_style'), 'docked');
  });

  await fixture(({ theme }) => {
    assert.equal(theme.mobileNavStyle, 'floating');
  }, { saved: { homura_mobile_nav_style: 'unknown' } });

  await fixture(({ theme }) => {
    assert.equal(theme.mobileNavStyle, 'docked');
  }, { saved: { homura_mobile_nav_style: 'docked' } });
});

test('19 套 Material 主题均有明暗色阶与一致的画布底色，且旧主题名在启动脚本与 Store 中平滑迁移', async () => {
  const { THEME_OPTIONS, THEME_SURFACE_CANVAS, normalizeThemeColor } = await import('../src/stores/theme.ts');
  assert.equal(THEME_OPTIONS.length, 19);
  for (const option of THEME_OPTIONS) {
    assert.match(tokens, new RegExp(`\\[data-theme="${option.name}"\\]`));
    assert.match(tokens, new RegExp(`\\[data-mode="dark"\\]\\[data-theme="${option.name}"\\]`));
    const block = tokens.match(new RegExp(`\\[data-theme="${option.name}"\\]\\s*\\{([^}]+)\\}`))?.[1];
    assert.ok(block, `${option.name} 缺少亮色块`);
    const lightCanvas = block.match(/--md-canvas-light:\s*(#[0-9A-Fa-f]{6});/)?.[1];
    const darkCanvas = block.match(/--md-canvas-dark:\s*(#[0-9A-Fa-f]{6});/)?.[1];
    assert.deepEqual(THEME_SURFACE_CANVAS[option.name], { light: lightCanvas, dark: darkCanvas });
    const bootEntry = bootScript.match(new RegExp(`(?:'${option.name}'|\\b${option.name}):\\s*\\{\\s*light:\\s*'([^']+)',\\s*dark:\\s*'([^']+)'\\s*\\}`));
    assert.ok(bootEntry, `homura-boot.js 缺少 ${option.name} 画布色`);
    assert.equal(bootEntry[1], lightCanvas);
    assert.equal(bootEntry[2], darkCanvas);
  }
  assert.equal(normalizeThemeColor('orchid'), 'deep-purple');
  assert.equal(normalizeThemeColor('violet'), 'indigo');
  assert.equal(normalizeThemeColor('sakura'), 'pink');
  assert.equal(normalizeThemeColor('mint'), 'teal');
  assert.equal(normalizeThemeColor('olive'), 'lime');
  assert.equal(normalizeThemeColor('unknown-theme'), 'deep-purple');

  await fixture(({ theme, boot, chrome }) => {
    boot();
    assert.equal(document.documentElement.dataset.theme, 'deep-purple');
    assert.equal(document.getElementById('homuraThemeColor').content, THEME_SURFACE_CANVAS['deep-purple'].light);
    assert.equal(document.documentElement.style.getPropertyValue('--homura-splash-bg'), THEME_SURFACE_CANVAS['deep-purple'].light);
    theme.setThemeColor('sakura');
    assert.equal(theme.themeColor, 'pink');
    assert.equal(document.documentElement.dataset.theme, 'pink');
    assert.equal(localStorage.getItem('homura_theme_color'), 'pink');
    assert.equal(document.getElementById('homuraThemeColor').content, THEME_SURFACE_CANVAS.pink.light);
    assert.deepEqual(chrome.at(-1), ['canvas', THEME_SURFACE_CANVAS.pink.light]);
  }, { saved: { homura_theme_color: 'orchid' } });

  await fixture(({ theme, boot }) => {
    boot();
    assert.equal(document.documentElement.dataset.theme, 'pink');
    assert.equal(document.getElementById('homuraThemeColor').content, THEME_SURFACE_CANVAS.pink.dark);
    assert.equal(document.documentElement.style.getPropertyValue('--homura-splash-bg'), THEME_SURFACE_CANVAS.pink.dark);
    assert.equal(theme.themeColor, 'pink');
  }, { saved: { homura_theme_color: 'sakura', homura_surface_mode: 'dark' } });
});

test('背景设置按主页和阅读页分别恢复，临时停用保留修订和构图，损坏配置回到默认值', async () => {
  const key = 'homura_custom_bg_v1';
  const homeId = 'web-' + 'a'.repeat(32);
  const readerId = 'native-' + 'b'.repeat(32);
  let saved = JSON.stringify({
    home: { assetId: homeId, enabled: true, opacity: 23, novelOnly: true },
    reader: { assetId: readerId, enabled: true, position: 'top' }
  });
  await fixture(({ theme }) => {
    theme.updateBackground('reader', { enabled: false, opacity: 17, blur: 4 });
    assert.equal(theme.homeBackground.opacity, 23);
    assert.equal(theme.homeBackground.enabled, true);
    saved = localStorage.getItem(key);
    assert.equal(saved.includes('base64'), false);
    assert.equal('novelOnly' in JSON.parse(saved).home, false);
  }, { saved: { [key]: saved } });
  await fixture(({ theme }) => {
    assert.equal(theme.homeBackground.assetId, homeId);
    assert.equal(theme.readerBackground.enabled, false);
    assert.equal(theme.readerBackground.assetId, readerId);
    assert.equal(theme.readerBackground.position, 'top');
    assert.equal(theme.readerBackground.blur, 4);
    assert.equal(theme.readerBackground.opacity, 17);
    assert.equal(theme.readerBackground.novelOnly, true);
  }, { saved: { [key]: saved } });
  await fixture(({ theme }) => {
    assert.equal(theme.homeBackground.assetId, null);
    assert.equal(theme.readerBackground.enabled, false);
  }, { saved: { [key]: '{' } });
});

test('旧标签页调整背景时保留其他页面的新修订，不恢复已删除的图片', () => fixture(({ theme }) => {
  const key = BACKGROUND_KEY;
  const readerId = 'web-' + 'c'.repeat(32);
  window.localStorage.setItem(key, JSON.stringify({ reader: { assetId: readerId, enabled: true } }));
  theme.updateBackground('home', { opacity: 35 });
  const saved = JSON.parse(window.localStorage.getItem(key));
  assert.equal(saved.home.assetId, null);
  assert.equal(saved.reader.assetId, readerId);
  assert.equal(theme.readerBackground.assetId, readerId);
  window.localStorage.removeItem(key);
  window.dispatchEvent(new window.StorageEvent('storage', { key }));
  assert.equal(theme.readerBackground.assetId, null);
}, { saved: { [BACKGROUND_KEY]: JSON.stringify({ home: { assetId: 'web-' + 'a'.repeat(32), enabled: true } }) } }));
