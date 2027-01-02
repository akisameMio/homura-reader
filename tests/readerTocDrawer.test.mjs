import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';
import { transform } from 'esbuild';

const MD_FADE_TEXT_STUB = `const MdFadeText = { props: { tag: { default: 'span' }, lines: { default: 1 } }, template: '<component :is="tag" class="md-fade-text"><slot /></component>' };`;

const { window } = new JSDOM('<div id="app"></div>');
Object.assign(globalThis, {
  window, document: window.document, Document: window.Document, Element: window.Element,
  HTMLElement: window.HTMLElement, SVGElement: window.SVGElement, Node: window.Node,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: callback => setTimeout(callback, 0), cancelAnimationFrame: clearTimeout
});
window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
}
const { createApp, h, nextTick, reactive } = await import('vue');
const { createPinia, setActivePinia } = await import('pinia');
const { useUiStore } = await import('../src/stores/ui.ts');
const require = createRequire(import.meta.url);

async function compile(name, replacements = []) {
  const source = await readFile(new URL(`../src/components/${name}.vue`, import.meta.url), 'utf8');
  const { descriptor } = parse(source);
  let compiled = compileScript(descriptor, { id: name, inlineTemplate: true }).content;
  compiled = compiled.replace(/from ["']vue["']/g, `from '${pathToFileURL(require.resolve('vue')).href}'`);
  compiled = compiled.replace("import MdFadeText from './MdFadeText.vue';", MD_FADE_TEXT_STUB);
  for (const [from, to] of replacements) compiled = compiled.replaceAll(from, to);
  compiled = compiled.replaceAll("'../composables/useI18n.ts'", `'${new URL('../src/composables/useI18n.ts', import.meta.url).href}'`);
  const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
  return `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
}

const iconStub = ["import MdIcon from './MdIcon.vue';", 'const MdIcon = { render: () => null };'];
const iconButton = await compile('MdIconButton', [
  ["'../services/spring.ts'", `'${new URL('../src/services/spring.ts', import.meta.url).href}'`]
]);
const header = await compile('ReaderDrawerHeader', [iconStub, ["'./MdIconButton.vue'", `'${iconButton}'`]]);
const segmented = await compile('MdSegmentedControl', [
  iconStub,
  ["'../services/spring.ts'", `'${new URL('../src/services/spring.ts', import.meta.url).href}'`]
]);
const sheet = await compile('MobileBottomSheet', [
  ["import DesktopScrollbar from './DesktopScrollbar.vue';", 'const DesktopScrollbar = { render: () => null };'],
  ["'./ReaderDrawerHeader.vue'", `'${header}'`],
  ...['composables/useViewport.ts', 'composables/useSheetDrag.ts', 'composables/useSheetSpring.ts',
    'composables/usePanelResizeTransition.ts', 'services/settingsSelectScrollLock.ts', 'services/sheetDialogs.ts'].map(file => (
    [`'../${file}'`, `'${new URL(`../src/${file}`, import.meta.url).href}'`]
  ))
]);
const m3Shape = await compile('M3Shape', [
  iconStub,
  ["'../services/m3Shapes.ts'", `'${new URL('../src/services/m3Shapes.ts', import.meta.url).href}'`]
]);
const tocTree = await compile('TocTreeList', [
  iconStub,
  ["'../services/tocTree.ts'", `'${new URL('../src/services/tocTree.ts', import.meta.url).href}'`],
  ["'../services/spring.ts'", `'${new URL('../src/services/spring.ts', import.meta.url).href}'`]
]);
const drawer = await compile('ReaderTocDrawer', [
  iconStub,
  ["'./MobileBottomSheet.vue'", `'${sheet}'`],
  ["'./MdSegmentedControl.vue'", `'${segmented}'`],
  ["'./M3Shape.vue'", `'${m3Shape}'`],
  ["'./TocTreeList.vue'", `'${tocTree}'`],
  ["import { useReaderStore } from '../stores/reader.ts';", 'const useReaderStore = () => globalThis.tocTestReader;'],
  ["import { useThemeStore } from '../stores/theme.ts';", "const useThemeStore = () => ({ readerSurfaceMode: 'settings', effectiveSurfaceMode: 'light', pureBlackMode: false });"],
  ["'../stores/ui.ts'", `'${new URL('../src/stores/ui.ts', import.meta.url).href}'`],
  ["'../services/tocTree.ts'", `'${new URL('../src/services/tocTree.ts', import.meta.url).href}'`],
  ["'../services/bookmarks.ts'", `'${new URL('../src/services/bookmarks.ts', import.meta.url).href}'`],
  ["'../services/readerLayout.ts'", `'${new URL('../src/services/readerLayout.ts', import.meta.url).href}'`]
]);
const { default: ReaderTocDrawer } = await import(drawer);

async function mount({ collection = true, manga = false, pdf = false, outline = null, toc = null, openResult = true, compact = false, pageCount = 3, currentIndex = 1 } = {}) {
  window.innerWidth = compact ? 390 : 1440;
  const pinia = createPinia();
  setActivePinia(pinia);
  const ui = useUiStore();
  const calls = [];
  const reader = reactive({
    currentBook: {
      id: 'a', title: '当前书本', type: manga ? 'manga' : 'novel',
      ...(pdf ? { format: 'pdf', outline } : {}),
      ...(toc ? { format: 'epub', toc } : {})
    },
    currentCollection: collection ? { id: 'shelf', title: '测试书库' } : null,
    collectionBooks: [{ id: 'a', title: '当前书本' }, { id: 'b', title: '下一本书' }],
    activePages: manga ? Array.from({ length: pageCount }) : [
      { chapterIndex: 0, title: '第一章' },
      { chapterIndex: 0, title: '第一章' },
      { chapterIndex: 1, title: '第二章' }
    ],
    currentIndex,
    currentBookmarks: [],
    openingBook: false,
    jumpToPage(index) { calls.push(['jump', index]); },
    async jumpToBookmark(bookmark) { calls.push(['jumpBookmark', bookmark.id, bookmark.pageIndex]); },
    removeBookmark(id) {
      calls.push(['removeBookmark', id]);
      reader.currentBookmarks = reader.currentBookmarks.filter(item => item.id !== id);
    },
    async openCollectionBook(id) { calls.push(['open', id]); return openResult; }
  });
  globalThis.tocTestReader = reader;
  const app = createApp({ render: () => h(ReaderTocDrawer) });
  app.use(pinia);
  app.mount('#app');
  const trigger = document.createElement('button');
  document.body.appendChild(trigger);
  trigger.focus();
  ui.openToc();
  await nextTick();
  await nextTick();
  return {
    ui, reader, calls, trigger,
    cleanup() { ui.resetReaderUi(); app.unmount(); trigger.remove(); }
  };
}

function tab(value) { return document.querySelector(`#reader-toc-tab-${value}`); }

test('章节与书库共用同一个抽屉，键盘切换更新面板并聚焦选中分类', async () => {
  const context = await mount();
  try {
    const sheet = document.querySelector('[role="dialog"]');
    assert.equal(document.querySelectorAll('.md-scrim').length, 1);
    assert.equal(document.activeElement.getAttribute('aria-label'), '关闭目录');
    assert.equal(document.querySelectorAll('#reader-toc-panel-book button').length, 2);
    assert.equal(document.querySelector('#reader-toc-panel-book [aria-current] .toc-node-label')?.textContent?.trim(), '第一章');
    tab('book').focus();
    tab('book').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await nextTick();
    assert.equal(tab('bookmarks').getAttribute('aria-selected'), 'true');
    assert.equal(document.activeElement, tab('bookmarks'));
    tab('bookmarks').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await nextTick();
    assert.equal(tab('collection').getAttribute('aria-selected'), 'true');
    assert.equal(document.querySelector('[role="dialog"]'), sheet);
    assert.equal(document.activeElement, tab('collection'));
    assert.equal(tab('collection').getAttribute('aria-selected'), 'true');
    assert.equal(document.querySelector('#reader-toc-panel-book').style.display, 'none');
    document.querySelector('[aria-label="打开合集书本：下一本书"]').click();
    await nextTick();
    assert.deepEqual(context.calls, [['open', 'b']]);
    assert.equal(context.ui.tocOpen, false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(document.activeElement, context.trigger);
  } finally { context.cleanup(); }
});

test('章节跳转使用聚合后的首个页号，保持目录抽屉展开而不退出阅读器', async () => {
  const context = await mount();
  try {
    document.querySelectorAll('#reader-toc-panel-book button')[1].click();
    assert.deepEqual(context.calls, [['jump', 2]]);
    assert.equal(context.ui.tocOpen, true);
    assert.equal(context.reader.currentBook.id, 'a');
  } finally { context.cleanup(); }
});

test('切书失败保留本目录和当前书；重复点当前书只关闭抽屉', async () => {
  const context = await mount({ openResult: false });
  try {
    tab('collection').click();
    await nextTick();
    document.querySelector('[aria-label="打开合集书本：下一本书"]').click();
    await nextTick();
    assert.equal(context.ui.tocOpen, true);
    assert.equal(tab('collection').getAttribute('aria-selected'), 'true');
    assert.equal(context.reader.currentBook.id, 'a');
    document.querySelector('[aria-label="打开合集书本：当前书本，正在阅读"]').click();
    assert.deepEqual(context.calls, [['open', 'b']]);
    assert.equal(context.ui.tocOpen, false);
  } finally { context.cleanup(); }
});

test('脱离书库时回到章节目录，无书库时不显示无效分类', async () => {
  const context = await mount();
  try {
    tab('collection').click();
    await nextTick();
    context.reader.currentCollection = null;
    await nextTick();
    assert.equal(tab('collection'), null);
    assert.ok(tab('bookmarks'));
    assert.equal(tab('book').getAttribute('aria-selected'), 'true');
    assert.equal(document.querySelector('#reader-toc-panel-book').style.display, '');
    document.querySelector('[role="dialog"]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(context.ui.tocOpen, false);
    assert.equal(context.reader.currentBook.id, 'a');
  } finally { context.cleanup(); }
});

test('漫画页码跳转保留原始索引，重新打开默认回到目录分类', async () => {
  const context = await mount({ manga: true });
  try {
    assert.equal(document.querySelectorAll('.md-toc-page').length, 3);
    document.querySelector('[aria-label="跳转到第 3 页"]').click();
    assert.deepEqual(context.calls, [['jump', 2]]);
    context.ui.openToc();
    await nextTick();
    tab('collection').click();
    await nextTick();
    context.ui.closeToc();
    await nextTick();
    context.ui.openToc();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tab('book').getAttribute('aria-selected'), 'true');
    context.ui.openSettings();
    assert.equal(context.ui.tocOpen, false);
    assert.equal(context.ui.readerDrawerOpen, true);
    context.ui.openToc();
    assert.equal(context.ui.settingsOpen, false);
    context.ui.openFontMenu();
    assert.equal(context.ui.tocOpen, false);
  } finally { context.cleanup(); }
});

test('PDF 有书签目录时按书签显示并跳转到对应页', async () => {
  const context = await mount({
    manga: true,
    pdf: true,
    outline: [
      { title: '第一章', page: 1, depth: 0 },
      { title: '第一节', page: 2, depth: 1 },
      { title: '第二章', page: 3, depth: 0 }
    ]
  });
  try {
    const buttons = [...document.querySelectorAll('#reader-toc-panel-book .toc-node-btn')];
    assert.equal(buttons.length, 3);
    assert.equal(document.querySelectorAll('.md-toc-page').length, 0);
    assert.equal(document.querySelector('.reader-toc-summary p').textContent, '3 条目录 · 3 页');
    assert.equal(buttons[1].getAttribute('aria-current'), 'page');
    assert.equal(buttons[1].closest('[role="treeitem"]').getAttribute('aria-level'), '2');
    // 点击统一开关按钮折叠「第一章」后应隐藏「第一节」，并由「收起 1 节」切回「展开 1 节」
    const toggleBtn = document.querySelector('#reader-toc-panel-book .toc-expand-btn');
    assert.match(toggleBtn.textContent, /收起 1 节/);
    toggleBtn.click();
    await nextTick();
    assert.equal(document.querySelectorAll('#reader-toc-panel-book .toc-node-btn').length, 2);
    assert.match(document.querySelector('#reader-toc-panel-book .toc-expand-btn').textContent, /展开 1 节/);
    // 再次点击同一个按钮展开
    document.querySelector('#reader-toc-panel-book .toc-expand-btn').click();
    await nextTick();
    assert.equal(document.querySelectorAll('#reader-toc-panel-book .toc-node-btn').length, 3);
    assert.match(document.querySelector('#reader-toc-panel-book .toc-expand-btn').textContent, /收起 1 节/);
    buttons[2].click();
    assert.deepEqual(context.calls, [['jump', 2]]);
    assert.equal(context.ui.tocOpen, true);
  } finally { context.cleanup(); }
});

test('大部漫画目录在抽屉尺寸落定前也只挂载附近行，支持键盘定位与点击跳转', async t => {
  const prototype = window.Element.prototype;
  const original = Object.getOwnPropertyDescriptor(prototype, 'clientHeight');
  Object.defineProperty(prototype, 'clientHeight', {
    ...original,
    get() {
      return this.classList.contains('reader-toc-scroll') ? 130_000 : original.get.call(this);
    }
  });
  t.after(() => Object.defineProperty(prototype, 'clientHeight', original));
  const context = await mount({ manga: true, pageCount: 13000, currentIndex: 9999, compact: true });
  try {
    await new Promise(resolve => setImmediate(resolve));
    const buttons = () => [...document.querySelectorAll('.reader-toc-pages button')];
    const current = document.querySelector('.reader-toc-pages [aria-current="page"]');
    assert.equal(current.textContent, '10000');
    assert.ok(buttons().length < 150);
    assert.equal(document.querySelector('.reader-toc-jump'), null);
    current.focus();
    current.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    await nextTick();
    assert.equal(document.activeElement.textContent, '13000');
    assert.ok(buttons().length < 150);

    document.activeElement.click();
    assert.deepEqual(context.calls, [['jump', 12999]]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(buttons().length, 0);
    assert.equal(document.activeElement, context.trigger);
  } finally { context.cleanup(); }
});

test('PDF 延迟加载书签目录时在打开抽屉后补齐并渲染条目', async () => {
  const context = await mount({ manga: true, pdf: true, outline: null });
  try {
    let loaded = 0;
    context.reader.pdfOutlineRevision = 0;
    context.reader.ensurePdfOutlineLoaded = async () => {
      loaded += 1;
      context.reader.currentBook.outline = [
        { title: '序章', page: 1, depth: 0 },
        { title: '正文', page: 2, depth: 0 }
      ];
      context.reader.pdfOutlineRevision += 1;
    };
    context.ui.closeToc();
    await new Promise(resolve => setImmediate(resolve));
    context.ui.openToc();
    await new Promise(resolve => setImmediate(resolve));
    await nextTick();
    assert.equal(loaded, 1);
    const buttons = [...document.querySelectorAll('#reader-toc-panel-book button')];
    assert.equal(buttons.length, 2);
    assert.equal(buttons[1].getAttribute('aria-current'), 'page');
  } finally { context.cleanup(); }
});

test('EPUB 漫画有自带目录时接入树形目录，支持纯分组折叠、当前页高亮与跳转', async () => {
  const context = await mount({
    manga: true,
    pageCount: 10,
    currentIndex: 4,
    toc: [
      { title: '第一卷', pageIndex: null, depth: 0 },
      { title: '第一话', pageIndex: 0, depth: 1 },
      { title: '第二话', pageIndex: 3, depth: 1 },
      { title: '第二卷', pageIndex: null, depth: 0 },
      { title: '第三话', pageIndex: 8, depth: 1 }
    ]
  });
  try {
    const panel = document.querySelector('#reader-toc-panel-book');
    assert.equal(panel.querySelectorAll('.md-toc-page').length, 0);
    assert.equal(document.querySelector('.reader-toc-summary p').textContent, '5 章 · 10 页');

    // 默认展开包含当前页的第一卷，折叠第二卷
    const nodes = [...panel.querySelectorAll('.toc-node-btn')];
    assert.equal(nodes.length, 4);
    assert.equal(nodes[0].classList.contains('is-group-only'), true);
    assert.equal(nodes[2].getAttribute('aria-current'), 'page');
    assert.equal(nodes[1].getAttribute('aria-current'), null);

    // 展开第二卷并点击第三话跳转页序
    const toggles = [...panel.querySelectorAll('.toc-expand-btn')];
    assert.equal(toggles.length, 2);
    toggles[1].click();
    await nextTick();
    const expandedNodes = [...panel.querySelectorAll('.toc-node-btn')];
    assert.equal(expandedNodes.length, 5);
    expandedNodes[4].click();
    assert.deepEqual(context.calls[0], ['jump', 8]);
  } finally {
    context.cleanup();
  }
});

test('PDF 没有书签时回退到页码网格', async () => {
  const context = await mount({ manga: true, pdf: true });
  try {
    assert.equal(document.querySelectorAll('.md-toc-page').length, 3);
    assert.equal(document.querySelector('#reader-toc-panel-book [aria-current]').getAttribute('aria-label'), '跳转到第 2 页');
    assert.equal(document.querySelector('.reader-toc-summary p').textContent, '3 页');
  } finally { context.cleanup(); }
});

test('切换到本目录只滚动抽屉自身，将当前书居中而不移动阅读画布', async () => {
  const context = await mount();
  try {
    const body = document.querySelector('.reader-toc-scroll');
    const active = document.querySelector('#reader-toc-panel-collection [aria-current]');
    body.getBoundingClientRect = () => ({ top: 100, height: 400 });
    active.getBoundingClientRect = () => ({ top: 860, height: 60 });
    document.documentElement.scrollTop = 80;
    tab('collection').click();
    await nextTick();
    await nextTick();
    assert.equal(body.scrollTop, 590);
    assert.equal(document.documentElement.scrollTop, 80);
  } finally {
    context.cleanup();
    document.documentElement.scrollTop = 0;
  }
});

test('手机目录使用共享底部面板，遮罩关闭后恢复阅读器焦点', async () => {
  const context = await mount({ compact: true });
  try {
    const panel = document.querySelector('#reader-toc-drawer');
    assert.ok(panel.classList.contains('md-mobile-sheet'));
    assert.ok(document.querySelector('#app').contains(panel));
    assert.ok(panel.querySelector('.md-mobile-sheet-body'));
    assert.equal(document.querySelector('dialog[open]'), null);
    document.querySelector('.md-scrim').click();
    await nextTick();
    assert.equal(context.ui.tocOpen, false);
    assert.equal(document.activeElement, context.trigger);
  } finally { context.cleanup(); }
});

test('书签页支持搜索筛选、跳转与删除', async () => {
  const context = await mount({ collection: false });
  try {
    const now = Date.now();
    context.reader.currentBookmarks = [
      {
        id: 'bm-1',
        bookId: 'a',
        chapterIndex: 0,
        chapterRatio: 0.5,
        pageIndex: 1,
        pageNumber: 2,
        chapterTitle: '十七话 游园会 其贰',
        excerpt: '猫来。就像玩传话游戏一样，最后事情传到了趾高气昂的侍女耳里。',
        createdAt: now
      },
      {
        id: 'bm-2',
        bookId: 'a',
        chapterIndex: 1,
        chapterRatio: 0,
        pageIndex: 2,
        pageNumber: 3,
        chapterTitle: '十八话 归途',
        excerpt: '夜风吹过长廊。',
        createdAt: now - 86_400_000
      }
    ];
    await nextTick();
    tab('bookmarks').click();
    await nextTick();
    assert.equal(document.querySelectorAll('.reader-bookmark-item').length, 2);
    assert.match(document.querySelector('.reader-bookmark-item').textContent, /十七话 游园会 其贰/);
    assert.match(document.querySelector('.reader-bookmark-item').textContent, /今天/);

    const searchInput = document.querySelector('.reader-bookmark-search-input');
    searchInput.value = '归途';
    searchInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await nextTick();
    assert.equal(document.querySelectorAll('.reader-bookmark-item').length, 1);
    assert.match(document.querySelector('.reader-bookmark-item').textContent, /十八话 归途/);

    document.querySelector('.reader-bookmark-btn.is-delete').click();
    await nextTick();
    assert.deepEqual(context.calls, [['removeBookmark', 'bm-2']]);

    document.querySelector('.reader-bookmark-search-clear').click();
    await nextTick();
    assert.equal(document.querySelectorAll('.reader-bookmark-item').length, 1);

    document.querySelector('.reader-bookmark-btn.is-jump').click();
    await nextTick();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(context.calls, [['removeBookmark', 'bm-2'], ['jumpBookmark', 'bm-1', 1]]);
    assert.equal(context.ui.tocOpen, false);
  } finally { context.cleanup(); }
});
