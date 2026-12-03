import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';
import { transform } from 'esbuild';
import {
  getCachedInstalledFonts,
  loadInstalledFonts,
  normalizeInstalledFontInfos,
  normalizeInstalledFontNames,
  resetInstalledFontsCache
} from '../src/services/systemFonts.ts';

const dom = new JSDOM('<div id="app"></div>');
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  SVGElement: dom.window.SVGElement,
  Node: dom.window.Node,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window)
});
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const { createPinia, setActivePinia } = await import('pinia');

function createStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    clear: () => { map.clear(); }
  };
}

test('normalizeInstalledFontNames 与 normalizeInstalledFontInfos 过滤隐藏/非法字体、合并能力并排序', () => {
  const result = normalizeInstalledFontNames([
    '.SF NS',
    '@SimSun',
    '  Songti SC ',
    'Academy Engraved LET',
    'songti sc',
    'url(https://bad.example)',
    'Al Nile',
    123,
    ''
  ]);
  assert.deepEqual(result, ['Academy Engraved LET', 'Al Nile', 'Songti SC']);

  const infos = normalizeInstalledFontInfos([
    { name: 'Songti SC', supportsCjk: true, supportsLatin: false },
    { name: 'songti sc', supportsCjk: false, supportsLatin: true },
    { name: 'Georgia', supportsCjk: false, supportsLatin: true },
    { name: '.SF NS', supportsCjk: true, supportsLatin: true }
  ]);
  assert.deepEqual(infos, [
    { name: 'Georgia', supportsCjk: false, supportsLatin: true },
    { name: 'Songti SC', supportsCjk: true, supportsLatin: true }
  ]);
});

test('置顶字体默认空列表，支持置顶已安装字体、取消置顶与持久化', async () => {
  const storage = createStorage();
  const prevStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  globalThis.localStorage = storage;
  globalThis.window = {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    navigator: { userAgent: '' }
  };
  try {
    const { useSettingsStore } = await import('../src/stores/settings.ts');
    setActivePinia(createPinia());
    const settings = useSettingsStore();

    assert.deepEqual(settings.pinnedFonts, []);
    assert.equal(settings.isPinnedFont('installed:Songti SC'), false);

    // 置顶已安装字体，最新置顶排在最前
    assert.equal(settings.togglePinnedFont('installed:Songti SC'), true);
    assert.equal(settings.togglePinnedFont('installed:PingFang SC'), true);
    assert.equal(settings.isPinnedFont('installed:PingFang SC'), true);
    assert.deepEqual(settings.pinnedFonts, ['installed:PingFang SC', 'installed:Songti SC']);

    // 非法值、system 和预设字体不允许置顶
    assert.equal(settings.togglePinnedFont('system'), false);
    assert.equal(settings.togglePinnedFont('song'), false);
    assert.equal(settings.togglePinnedFont('installed:bad;font'), false);
    assert.deepEqual(settings.pinnedFonts, ['installed:PingFang SC', 'installed:Songti SC']);

    // 取消置顶并重新实例化后持久化应生效
    assert.equal(settings.togglePinnedFont('installed:PingFang SC'), false);
    assert.deepEqual(settings.pinnedFonts, ['installed:Songti SC']);

    setActivePinia(createPinia());
    const reloaded = useSettingsStore();
    assert.deepEqual(reloaded.pinnedFonts, ['installed:Songti SC']);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.window = prevWindow;
  }
});

test('loadInstalledFonts 在 Tauri 命令首次失败时不缓存空结果，后续成功返回后正确规范化并缓存', async () => {
  const prevWindow = globalThis.window;
  const prevWarn = console.warn;
  resetInstalledFontsCache();
  let calls = 0;
  console.warn = () => {};
  globalThis.window = {
    __TAURI__: {
      core: {
        invoke: async command => {
          if (command === 'list_system_fonts_info') throw new Error('unknown command');
          assert.equal(command, 'list_system_fonts');
          calls += 1;
          if (calls === 1) throw new Error('acl denied');
          return ['  Songti SC ', '.SF NS', 'PingFang SC', 'songti sc'];
        }
      }
    }
  };
  try {
    assert.deepEqual(await loadInstalledFonts(), []);
    assert.deepEqual(getCachedInstalledFonts(), []);

    const loaded = await loadInstalledFonts();
    assert.deepEqual(loaded, ['PingFang SC', 'Songti SC']);
    assert.deepEqual(getCachedInstalledFonts(), ['PingFang SC', 'Songti SC']);

    // 命中缓存后不再重复调用原生命令
    assert.deepEqual(await loadInstalledFonts(), ['PingFang SC', 'Songti SC']);
    assert.equal(calls, 2);
  } finally {
    resetInstalledFontsCache();
    console.warn = prevWarn;
    globalThis.window = prevWindow;
  }
});

test('置顶字体对非法存储值回退空数组，并兼容迁移旧收藏中的已安装字体', async () => {
  const storage = createStorage();
  const prevStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  globalThis.localStorage = storage;
  globalThis.window = {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    navigator: { userAgent: '' }
  };
  try {
    const { useSettingsStore } = await import('../src/stores/settings.ts');

    storage.setItem('homura_pinned_fonts', JSON.stringify(['invalid-font', 'system', 'song']));
    setActivePinia(createPinia());
    assert.deepEqual(useSettingsStore().pinnedFonts, []);

    storage.removeItem('homura_pinned_fonts');
    storage.setItem('homura_favorite_fonts', JSON.stringify(['song', 'installed:PingFang SC', 'kai', 'installed:bad;font']));
    setActivePinia(createPinia());
    assert.deepEqual(useSettingsStore().pinnedFonts, ['installed:PingFang SC']);
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.window = prevWindow;
  }
});

test('ReaderFontDrawer 支持中英分页筛选、置顶与点选立即生效且不自动关闭', async () => {
  const prevStorage = globalThis.localStorage;
  const prevTauri = dom.window.__TAURI__;
  const storage = createStorage();
  resetInstalledFontsCache();
  globalThis.localStorage = storage;
  dom.window.document.querySelector('#app').innerHTML = '';
  dom.window.__TAURI__ = {
    core: {
      invoke: async command => (command === 'list_system_fonts_info'
        ? [
          { name: 'Al Nile', supportsCjk: false, supportsLatin: true },
          { name: 'Georgia', supportsCjk: false, supportsLatin: true },
          { name: 'PingFang SC', supportsCjk: true, supportsLatin: true },
          { name: 'Songti SC', supportsCjk: true, supportsLatin: true }
        ]
        : [])
    }
  };

  let app = null;
  try {
    const { createApp, h, nextTick, reactive } = await import('vue');
    const require = createRequire(import.meta.url);
    const vueHref = pathToFileURL(require.resolve('vue')).href;
    const source = await readFile(new URL('../src/components/ReaderFontDrawer.vue', import.meta.url), 'utf8');
    const { descriptor } = parse(source);
    let compiled = compileScript(descriptor, { id: 'reader-font-drawer-test', inlineTemplate: true }).content;
    compiled = compiled.replace(/from ["']vue["']/g, `from '${vueHref}'`);
    const readerMock = reactive({
      layoutConfig: { fontFamily: 'system', latinFontFamily: 'follow' },
      setFontFamily(value) { this.layoutConfig.fontFamily = value; },
      setLatinFontFamily(value) { this.layoutConfig.latinFontFamily = value; }
    });
    globalThis.__homuraTestReaderMock = readerMock;
    compiled = compiled.replace(
      "import { useReaderStore } from '../stores/reader.ts';",
      "const useReaderStore = () => globalThis.__homuraTestReaderMock;"
    );
    compiled = compiled.replace(
      "import MobileBottomSheet from './MobileBottomSheet.vue';",
      "const MobileBottomSheet = { props: ['open'], setup(_, { slots }) { return () => h('div', { class: 'sheet' }, [slots.status?.(), slots.default?.(), slots.footer?.()]); } };"
    );
    compiled = compiled.replace(
      "import MdIcon from './MdIcon.vue';",
      "const MdIcon = { props: ['name', 'filled'], setup(p) { return () => h('i', { 'data-icon': p.name, 'data-filled': String(!!p.filled) }, p.name); } };"
    );
    compiled = compiled.replace(
      "import MdIconButton from './MdIconButton.vue';",
      "const MdIconButton = { setup(_, { slots }) { return () => h('button', slots.default?.()); } };"
    );
    compiled = compiled.replace(
      "import MdSegmentedControl from './MdSegmentedControl.vue';",
      "const MdSegmentedControl = { props: ['modelValue', 'options'], emits: ['update:modelValue'], setup(p, { emit }) { return () => h('div', { class: 'tabs' }, p.options.map(opt => h('button', { 'data-tab': opt.value, onClick: () => emit('update:modelValue', opt.value) }, opt.label))); } };"
    );
    compiled = compiled.replace(
      "import MdSwitch from './MdSwitch.vue';",
      "const MdSwitch = { setup(_, { slots }) { return () => h('button', { role: 'switch' }, [h('span', slots.default?.())]); } };"
    );
    compiled = `import { h } from '${vueHref}';\n${compiled}`;
    for (const file of [
      'stores/settings.ts',
      'stores/ui.ts',
      'services/readerLayout.ts',
      'services/systemFonts.ts',
      'composables/useI18n.ts'
    ]) {
      compiled = compiled.replaceAll(`'../${file}'`, `'${new URL(`../src/${file}`, import.meta.url).href}'`);
    }
    const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
    const { default: ReaderFontDrawer } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

    const { useUiStore } = await import('../src/stores/ui.ts');
    const pinia = createPinia();
    setActivePinia(pinia);
    app = createApp({ render: () => h(ReaderFontDrawer) });
    app.use(pinia);
    app.mount('#app');

    const ui = useUiStore();
    ui.openFontMenu('cjk');
    for (let i = 0; i < 6; i++) await nextTick();
    await new Promise(resolve => setTimeout(resolve, 10));
    await nextTick();

    // 中文页签：仅展示预设字体 + 支持中文的已安装字体
    const cjkPanel = dom.window.document.getElementById('reader-font-panel-cjk');
    const latinPanel = dom.window.document.getElementById('reader-font-panel-latin');
    assert.equal(cjkPanel.hidden, false);
    assert.equal(latinPanel.hidden, true);
    const cjkLists = cjkPanel.querySelectorAll('.reader-font-list');
    assert.equal(cjkLists.length, 2);
    assert.deepEqual(
      [...cjkLists[0].querySelectorAll('.reader-font-name')].map(el => el.textContent),
      ['方体', '宋体', '楷体', '圆体']
    );
    assert.deepEqual(
      [...cjkLists[1].querySelectorAll('.reader-font-name')].map(el => el.textContent),
      ['PingFang SC', 'Songti SC']
    );

    // 置顶 Songti SC
    cjkLists[1].querySelectorAll('.reader-font-pin')[1].click();
    await nextTick();
    assert.deepEqual(
      [...cjkLists[1].querySelectorAll('.reader-font-name')].map(el => el.textContent),
      ['Songti SC', 'PingFang SC']
    );

    // 选中 Songti SC：立即生效且不自动关闭面板
    cjkLists[1].querySelectorAll('.reader-font-option')[0].click();
    await nextTick();
    assert.equal(readerMock.layoutConfig.fontFamily, 'installed:Songti SC');
    assert.equal(ui.fontMenuOpen, true);

    // 切换到英文页签：顶部为跟随中文字体，下方仅显示纯西文字体
    dom.window.document.querySelector('button[data-tab="latin"]').click();
    await nextTick();
    assert.equal(cjkPanel.hidden, true);
    assert.equal(latinPanel.hidden, false);
    assert.equal(latinPanel.querySelector('.reader-font-default span').textContent.trim(), '跟随中文字体');
    const latinLists = latinPanel.querySelectorAll('.reader-font-list');
    assert.equal(latinLists.length, 1);
    assert.deepEqual(
      [...latinLists[0].querySelectorAll('.reader-font-name')].map(el => el.textContent),
      ['Al Nile', 'Georgia']
    );

    // 选中 Georgia：立即生效且不自动关闭面板
    latinLists[0].querySelectorAll('.reader-font-option')[1].click();
    await nextTick();
    assert.equal(readerMock.layoutConfig.latinFontFamily, 'installed:Georgia');
    assert.equal(ui.fontMenuOpen, true);
  } finally {
    delete globalThis.__homuraTestReaderMock;
    app?.unmount();
    resetInstalledFontsCache();
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
    if (prevTauri === undefined) delete dom.window.__TAURI__;
    else dom.window.__TAURI__ = prevTauri;
  }
});
