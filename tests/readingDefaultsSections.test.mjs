import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { BACKGROUND_KEY } from '../src/services/backgroundStorage.ts';
import { DEFAULT_TTS_SETTINGS } from '../src/services/ttsConstraints.ts';
import { createDefaultHttpPreset } from '../src/services/ttsHttpTemplate.ts';
import { DEFAULT_READER_SETTINGS, useSettingsStore } from '../src/stores/settings.ts';
import { useThemeStore } from '../src/stores/theme.ts';
import { useUiStore } from '../src/stores/ui.ts';

// Node 不处理 Vite 的静态资源查询，沿用 readerModes 测试里的 ?url 替身。
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) return { url: 'data:text/javascript,export default "worker.js"', shortCircuit: true };
    return nextResolve(specifier, context);
  }
});
const { useTtsStore } = await import('../src/stores/tts.ts');

async function withStoreEnv(run, saved = {}) {
  const dom = new JSDOM('<!doctype html><html data-mode="light"><body></body></html>', {
    url: 'http://localhost/'
  });
  const names = ['window', 'document', 'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const previous = new Map(names.map(name => [name, globalThis[name]]));
  let frame = 0;
  dom.window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {}
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: () => ++frame,
    cancelAnimationFrame() {}
  });
  for (const [key, value] of Object.entries(saved)) {
    localStorage.setItem(key, value);
  }
  const pinia = createPinia();
  setActivePinia(pinia);
  try {
    await run({
      settings: useSettingsStore(),
      theme: useThemeStore(),
      tts: useTtsStore(),
      ui: useUiStore()
    });
  } finally {
    disposePinia(pinia);
    dom.window.close();
    for (const [name, value] of previous) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
}

test('resetTypographyDefaults 仅重置排版字段和音量键，保留条漫模式', () => withStoreEnv(({ settings }) => {
  settings.setDefaultReadingDirection('rtl');
  settings.setReaderDefault('verticalText', true);
  settings.setReaderDefault('verticalAutoRtl', false);
  settings.setReaderDefault('followBookLayout', false);
  settings.setReaderDefault('spread', 1);
  settings.setReaderDefault('coverOffset', false);
  settings.setReaderDefault('fontSize', 28);
  settings.setReaderDefault('webtoonFit', 'wide');
  settings.setReaderDefault('fontFamily', 'serif');
  settings.setReaderDefault('lineHeight', 'loose');
  settings.setReaderDefault('pageMargin', 'wide');
  settings.setVolumeKeysTurnPage(true);
  settings.setTransitionStyle('scroll');

  assert.equal(settings.readerDefaults.direction, 'vertical');

  settings.resetTypographyDefaults();

  assert.equal(settings.readerDefaults.direction, 'vertical');
  assert.equal(settings.readerDefaults.directionByBook, DEFAULT_READER_SETTINGS.directionByBook);
  assert.equal(settings.readerDefaults.pagedDirection, DEFAULT_READER_SETTINGS.pagedDirection);
  assert.equal(settings.readerDefaults.verticalText, DEFAULT_READER_SETTINGS.verticalText);
  assert.equal(settings.readerDefaults.verticalAutoRtl, DEFAULT_READER_SETTINGS.verticalAutoRtl);
  assert.equal(settings.readerDefaults.followBookLayout, DEFAULT_READER_SETTINGS.followBookLayout);
  assert.equal(settings.readerDefaults.spread, DEFAULT_READER_SETTINGS.spread);
  assert.equal(settings.readerDefaults.coverOffset, DEFAULT_READER_SETTINGS.coverOffset);
  assert.equal(settings.readerDefaults.fontSize, DEFAULT_READER_SETTINGS.fontSize);
  assert.equal(settings.readerDefaults.webtoonFit, DEFAULT_READER_SETTINGS.webtoonFit);
  assert.equal(settings.readerDefaults.fontFamily, DEFAULT_READER_SETTINGS.fontFamily);
  assert.equal(settings.readerDefaults.latinFontFamily, DEFAULT_READER_SETTINGS.latinFontFamily);
  assert.equal(settings.readerDefaults.lineHeight, DEFAULT_READER_SETTINGS.lineHeight);
  assert.equal(settings.readerDefaults.pageMargin, DEFAULT_READER_SETTINGS.pageMargin);
  assert.equal(settings.volumeKeysTurnPage, false);
}));

test('resetReadingAppearanceDefaults 还原纸面、翻页方式并退出条漫，保留阅读背景', () => {
  const validAssetId = `web-${'a'.repeat(32)}`;
  const savedBackground = JSON.stringify({
    home: { assetId: null, enabled: false, opacity: 35, blur: 0, fit: 'cover', position: 'center', nightDim: true },
    reader: { assetId: validAssetId, enabled: true, opacity: 45, blur: 4, fit: 'cover', position: 'top', nightDim: true, novelOnly: true }
  });
  return withStoreEnv(({ settings, theme }) => {
    theme.setReaderSurfaceMode('green');
    settings.setDefaultReadingDirection('rtl');
    settings.setTransitionStyle('scroll');
    settings.setReaderDefault('fontSize', 26);

    settings.resetReadingAppearanceDefaults();

    assert.equal(theme.readerSurfaceMode, 'parchment');
    assert.equal(theme.transitionStyle, 'slide');
    assert.equal(settings.readerDefaults.direction, 'rtl');
    assert.equal(settings.readerDefaults.imageEnhance, DEFAULT_READER_SETTINGS.imageEnhance);
    assert.equal(settings.readerDefaults.fontSize, 26);
    assert.equal(theme.readerBackground.assetId, validAssetId);
    assert.equal(theme.readerBackground.enabled, true);
  }, { [BACKGROUND_KEY]: savedBackground });
});

test('tts.resetSettings 还原语音参数与开关，保留 HTTP 预设及 activePresetId', () => withStoreEnv(async ({ tts }) => {
  const preset = createDefaultHttpPreset({ id: 'preset_keep', name: '保留预设' });
  tts.savePreset(preset);
  await tts.updateSettings({
    engine: 'http',
    voiceId: 'voice-custom',
    rate: 1.8,
    pitch: 1.4,
    volume: 0.65,
    preferRubyText: true,
    activePresetId: preset.id
  });

  await tts.resetSettings();

  assert.equal(tts.settings.engine, DEFAULT_TTS_SETTINGS.engine);
  assert.equal(tts.settings.voiceId, DEFAULT_TTS_SETTINGS.voiceId);
  assert.equal(tts.settings.rate, DEFAULT_TTS_SETTINGS.rate);
  assert.equal(tts.settings.pitch, DEFAULT_TTS_SETTINGS.pitch);
  assert.equal(tts.settings.volume, DEFAULT_TTS_SETTINGS.volume);
  assert.equal(tts.settings.preferRubyText, DEFAULT_TTS_SETTINGS.preferRubyText);
  assert.equal(tts.settings.activePresetId, preset.id);
  assert.equal(tts.presets.length, 1);
  assert.equal(tts.presets[0].id, preset.id);
}));

test('ui.requestReadingDefaults 关闭阅读器抽屉并传递目标板块', () => withStoreEnv(({ ui }) => {
  ui.openTts();
  assert.equal(ui.ttsOpen, true);

  ui.requestReadingDefaults('tts');
  assert.equal(ui.ttsOpen, false);
  assert.equal(ui.settingsOpen, false);
  assert.equal(ui.tocOpen, false);
  assert.equal(ui.fontMenuOpen, false);
  assert.equal(ui.pendingReadingDefaultsTab, 'tts');

  assert.equal(ui.consumeReadingDefaultsTab(), 'tts');
  assert.equal(ui.pendingReadingDefaultsTab, null);
}));
