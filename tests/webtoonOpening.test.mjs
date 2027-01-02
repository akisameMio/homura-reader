import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';
import { transform } from 'esbuild';

const MD_FADE_TEXT_STUB = `const MdFadeText = { props: { tag: { default: 'span' }, lines: { default: 1 } }, template: '<component :is="tag" class="md-fade-text"><slot /></component>' };`;

const require = createRequire(import.meta.url);
const vueUrl = pathToFileURL(require.resolve('vue')).href;

const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/' });
const { window } = dom;

let layoutState;

let rafQueue = [];
let rafId = 1;

Object.assign(globalThis, {
  window,
  document: window.document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  Node: window.Node,
  getComputedStyle: window.getComputedStyle.bind(window),
  ResizeObserver: class {
    constructor(callback) {
      this.callback = callback;
    }
    observe() {
      layoutState.resizeCallbacks.add(this.callback);
    }
    disconnect() {
      layoutState.resizeCallbacks.delete(this.callback);
    }
  },
  requestAnimationFrame: cb => {
    const id = rafId++;
    rafQueue.push({ id, cb });
    return id;
  },
  cancelAnimationFrame: id => {
    rafQueue = rafQueue.filter(item => item.id !== id);
  }
});

function flushAnimationFrames() {
  const batch = rafQueue.splice(0);
  for (const item of batch) item.cb(performance.now());
}

Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { get: () => 400 });

Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { get: () => layoutState.clientHeight });

Object.defineProperty(window.HTMLElement.prototype, 'scrollHeight', {
  get() {
    if (this.matches?.('[data-reader-scroll]')) {
      if (this.dataset.webtoonFit) {
        return Array.from(this.children).reduce((height, child) => {
          if (child.style.display === 'none') return height;
          const childHeight = child.style.height.startsWith('calc(') ? 72 : parseFloat(child.style.height) || 0;
          return height + childHeight + (parseFloat(child.style.marginBottom) || 0);
        }, 16);
      }
      return this.querySelectorAll('[data-novel-section]').length * 1000;
    }
    return 0;
  }
});

window.HTMLElement.prototype.getBoundingClientRect = function () {
  if (this.matches?.('[data-reader-scroll]')) {
    return { top: 0, bottom: layoutState.clientHeight, height: layoutState.clientHeight, left: 0, right: 400, width: 400 };
  }
  if (this.matches?.('[data-novel-section]')) {
    const idx = Number(this.id.replace('webtoon-page-', ''));
    return { top: idx * 1000, bottom: idx * 1000 + 800, height: 800, left: 0, right: 400, width: 400 };
  }
  return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0 };
};

window.HTMLElement.prototype.scrollTo = function (options) {
  if (layoutState.throwOnInstant && options?.behavior === 'instant') {
    throw new TypeError("Failed to execute 'scrollTo' on 'Element': The provided value 'instant' is not a valid enum value of type ScrollBehavior.");
  }
  const maxScroll = Math.max(0, this.scrollHeight - this.clientHeight);
  this.scrollTop = Math.min(maxScroll, Math.max(0, Number(options?.top) || 0));
};

const IMPORT_FROM_RE = /^import\s+(?:type\s+)?[\s\S]*?\s+from\s+['"]([^'"]+)['"];?/gm;

async function loadEpubScrollChapter() {
  const source = await readFile(new URL('../src/components/EpubScrollChapter.vue', import.meta.url), 'utf8');
  const { descriptor } = parse(source);
  let compiled = compileScript(descriptor, { id: 'epub-scroll-chapter-test', inlineTemplate: true }).content;
  compiled = compiled.replace(IMPORT_FROM_RE, (line, specifier) => {
    if (specifier === 'vue') return line.replace(specifier, vueUrl);
    if (specifier.endsWith('/tts.ts')) return "const useTtsStore = () => ({ isActive: false, bookId: '', chapterIndex: -1, currentText: '', followPaused: false, settings: { preferRubyText: false }, setFollowPaused() {}, startFromTextPrefix() {} });";
    if (specifier.startsWith('../')) return line.replace(specifier, new URL('../src/components/' + specifier, import.meta.url).href);
    return line;
  });
  const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  return mod.default;
}

async function loadWebtoonView() {
  globalThis.__testEpubScrollChapter = await loadEpubScrollChapter();
  const source = await readFile(new URL('../src/components/WebtoonView.vue', import.meta.url), 'utf8');
  const { descriptor } = parse(source);
  let compiled = compileScript(descriptor, { id: 'webtoon-opening-test', inlineTemplate: true }).content;
  compiled = compiled.replace(IMPORT_FROM_RE, (line, specifier) => {
    if (specifier === 'vue') return line.replace(specifier, vueUrl);
    if (specifier.endsWith('/reader.ts')) return 'const useReaderStore = () => globalThis.webtoonOpeningTestReader;';
    if (specifier.endsWith('/theme.ts')) {
      return 'const useThemeStore = () => ({ readerSurfaceMode: "light", surfaceMode: "light", effectiveSurfaceMode: "light", themeColor: "orchid" });';
    }
    if (specifier.endsWith('/tts.ts')) {
      return "const useTtsStore = () => ({ isActive: false, bookId: '', chapterIndex: -1, currentText: '', followPaused: false, settings: { preferRubyText: false }, setFollowPaused() {}, startFromTextPrefix() {} });";
    }
    if (specifier.endsWith('/ui.ts')) return 'const useUiStore = () => ({ readerDrawerOpen: false, imagePreview: null });';
    if (specifier.endsWith('/pagination.ts')) {
      return 'const decodePageImage = (...args) => globalThis.webtoonOpeningTestDecode(...args); const releaseDistantPageUrls = () => {};';
    }
    if (specifier.endsWith('/readerLayout.ts')) return 'const resolveProseStyle = () => ({});';
    if (specifier.endsWith('/readerTransition.ts')) return 'const decodeVisibleReaderImages = async () => {}; const standaloneCover = () => null;';
    if (specifier.endsWith('/runtimeLogs.ts')) return 'const logRuntimeOperation = () => {};';
    if (specifier.endsWith('/useI18n.ts')) return 'const useI18n = () => ({ t: value => value });';
    if (specifier.endsWith('/EpubScrollChapter.vue')) return 'const EpubScrollChapter = globalThis.__testEpubScrollChapter;';
    if (specifier.endsWith('/MdFadeText.vue')) return MD_FADE_TEXT_STUB;
    if (specifier.endsWith('/ReaderFooter.vue')) return 'const ReaderFooter = { render: () => null };';
    if (specifier.endsWith('/TtsContextMenu.vue')) return 'const TtsContextMenu = { render: () => null };';
    if (specifier.endsWith('/TtsHoverPreviewOverlay.vue')) return 'const TtsHoverPreviewOverlay = { render: () => null };';
    if (specifier.startsWith('../')) return line.replace(specifier, new URL('../src/components/' + specifier, import.meta.url).href);
    return line;
  });
  const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  return mod.default;
}

async function loadReaderModal(vue) {
  const source = await readFile(new URL('../src/components/ReaderModal.vue', import.meta.url), 'utf8');
  const { descriptor } = parse(source);
  let compiled = compileScript(descriptor, { id: 'reader-modal-opening-test', inlineTemplate: true }).content;
  compiled = compiled.replace(/import .* from ['"]([^'"]+)['"];?/g, (line, specifier) => {
    if (specifier === 'vue') return line.replace(specifier, vueUrl);
    if (specifier.endsWith('/reader.ts')) return 'const useReaderStore = () => globalThis.modalTestReader;';
    if (specifier.endsWith('/ui.ts')) return 'const useUiStore = () => ({ readerDrawerOpen: false, readerChromeVisible: false, readerChromeEngaged: false, imagePreview: null, resetReaderUi() {} });';
    if (specifier.endsWith('/theme.ts')) return 'const useThemeStore = () => ({ readerSurfaceMode: "light", transitionStyle: "slide", setReaderActive() {} });';
    if (specifier.endsWith('/stats.ts')) return 'const useStatsStore = () => ({ recentGoalAchievement: null });';
    if (specifier.endsWith('/useViewport.ts')) return `import { ref as _vRef } from '${vueUrl}'; const useViewport = () => ({ isCompact: _vRef(true) });`;
    if (specifier.endsWith('/useShortcuts.ts')) return 'const useShortcuts = () => {};';
    if (specifier.endsWith('/useAndroidBackExit.ts')) return 'const useAndroidBackExit = () => false;';
    if (specifier.endsWith('/useReaderBackDismiss.ts')) return `import { ref as _vRef2 } from '${vueUrl}'; const useReaderBackDismiss = () => ({ onPointerDown() {}, onPointerMove() {}, onPointerUp() {}, onPointerCancel() {}, onPointerLostCapture() {}, dismissWithPredictiveBack() {}, readerDismissing: _vRef2(false) });`;
    if (specifier.endsWith('/useReaderChromeContrast.ts')) return 'const useReaderChromeContrast = () => ({ setContrastPage() {}, updateChromeContrast() {} });';
    if (specifier.endsWith('/useVolumeKeys.ts')) return 'const useVolumeKeys = () => {};';
    if (specifier.endsWith('/useI18n.ts')) return 'const useI18n = () => ({ t: value => value });';
    if (specifier.endsWith('/readerGestures.ts')) return 'const classifyReaderGesture = () => ({ type: "cancel" });';
    if (specifier.endsWith('/readerImagePreview.ts')) return 'const readerImageAtPoint = () => null;';
    if (specifier.endsWith('/platform.ts')) return 'const isAndroid = true;';
    if (specifier.endsWith('/WebtoonView.vue')) return 'const WebtoonView = { setup(p, c) { return globalThis.modalTestWebtoonStub.setup(p, c); } };';
    if (specifier.endsWith('/PaginatedView.vue')) return 'const PaginatedView = { render: () => null };';
    if (specifier.endsWith('.vue')) {
      const match = specifier.match(/\/([^/]+)\.vue$/);
      return `const ${match[1]} = { render: () => null };`;
    }
    if (specifier.startsWith('../')) return line.replace(specifier, new URL('../src/components/' + specifier, import.meta.url).href);
    return line;
  });
  const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  return mod.default;
}

const { createApp, reactive, nextTick, onMounted, h } = await import(vueUrl);
const WebtoonView = await loadWebtoonView();
const ReaderModal = await loadReaderModal();

function makeMangaBook(count, withDimensions = true) {
  const pageItems = Array.from({ length: count }, (_, idx) => ({
    nativeArchiveId: 'epub-1',
    nativeIndex: idx,
    imageWidth: withDimensions ? 800 : 0,
    imageHeight: withDimensions ? 1200 : 0,
    url: null
  }));
  return {
    id: 'epub-1',
    type: 'manga',
    format: 'epub',
    title: 'Test EPUB Manga',
    pageItems,
    pageCount: count
  };
}

function makeReaderState(book, currentIndex, layout = {}) {
  return reactive({
    currentBook: book,
    currentIndex,
    activePages: (book.pageItems || []).map((item, idx) => ({
      pageNumber: idx + 1,
      itemRef: item,
      imageWidth: item.imageWidth,
      imageHeight: item.imageHeight
    })),
    layoutConfig: {
      direction: 'vertical',
      webtoonFit: 'screen',
      ...layout
    },
    webtoonBounds: { atStart: false, atEnd: false },
    webtoonScrollBy: null,
    webtoonScrollTo: null,
    pageIndicator: '1 / 1',
    sliderValue: 0,
    touchProgress() {}
  });
}

function resetTestEnv(overrides = {}) {
  rafQueue = [];
  layoutState = {
    clientHeight: 600,
    throwOnInstant: false,
    resizeCallbacks: new Set(),
    ...overrides
  };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

test('稳定尺寸 EPUB 漫画在条漫开屏（首页与第 30 页）正确触发 first-frame', async () => {
  for (const initialIndex of [0, 30]) {
    resetTestEnv();
    const book = makeMangaBook(50, true);
    globalThis.webtoonOpeningTestReader = makeReaderState(book, initialIndex);
    const decoded = [];
    globalThis.webtoonOpeningTestDecode = async (imgEl, pageObj) => {
      decoded.push(pageObj.nativeIndex);
      imgEl.setAttribute('src', `asset://localhost/${pageObj.nativeIndex}.webp`);
      Object.defineProperty(imgEl, 'complete', { value: true, configurable: true });
      Object.defineProperty(imgEl, 'naturalWidth', { value: 800, configurable: true });
      Object.defineProperty(imgEl, 'naturalHeight', { value: 1200, configurable: true });
      return true;
    };

    const events = [];
    const Host = {
      render() {
        return h(WebtoonView, {
          opening: true,
          onFirstFrame: (b, ready, cover) => events.push({ book: b, ready, cover })
        });
      }
    };
    const app = createApp(Host);
    app.mount('#app');
    try {
      await flushMicrotasks(12);
      assert.equal(events.length, 1, `initialIndex=${initialIndex} 应触发一次 first-frame`);
      assert.equal(events[0].ready, true);
      if (initialIndex === 0) {
        assert.ok(events[0].cover, '首页开屏应传递封面元素用于共享元素动画');
      } else {
        assert.equal(events[0].cover, null);
        const root = document.querySelector('[data-reader-scroll]');
        assert.equal(root.scrollTop, 8 + initialIndex * 504 - 56, '恢复第 30 页时应提前对齐滚动位置');
      }
      assert.ok(decoded.includes(initialIndex));
    } finally {
      app.unmount();
    }
  }
  delete globalThis.webtoonOpeningTestReader;
  delete globalThis.webtoonOpeningTestDecode;
});

test('挂载瞬间容器未布局时，不回落末页并等布局就绪后正常完成开屏', async () => {
  resetTestEnv({ clientHeight: 0 });
  const book = makeMangaBook(50, true);
  globalThis.webtoonOpeningTestReader = makeReaderState(book, 0);
  const decoded = [];
  globalThis.webtoonOpeningTestDecode = async (imgEl, pageObj) => {
    decoded.push(pageObj.nativeIndex);
    imgEl.setAttribute('src', `asset://localhost/${pageObj.nativeIndex}.webp`);
    Object.defineProperty(imgEl, 'complete', { value: true, configurable: true });
    Object.defineProperty(imgEl, 'naturalWidth', { value: 800, configurable: true });
    Object.defineProperty(imgEl, 'naturalHeight', { value: 1200, configurable: true });
    return true;
  };

  const events = [];
  const Host = {
    render() {
      return h(WebtoonView, {
        opening: true,
        onFirstFrame: (b, ready, cover) => events.push({ book: b, ready, cover })
      });
    }
  };
  const app = createApp(Host);
  app.mount('#app');
  try {
    await flushMicrotasks(10);
    assert.deepEqual(decoded, [0], '容器未布局时绝不应误判全 0 偏移而尝试解码末页 49');
    assert.equal(events.length, 0, '容器 clientHeight=0 时不应过早报告首帧就绪');

    layoutState.clientHeight = 600;
    for (const cb of layoutState.resizeCallbacks) cb();
    flushAnimationFrames();
    await flushMicrotasks(12);

    assert.equal(events.length, 1, '布局恢复后 ResizeObserver 驱动开屏首帧完成');
    assert.equal(events[0].ready, true);
    assert.ok(decoded.includes(0) && decoded.includes(1));
    assert.ok(!decoded.includes(49));
  } finally {
    app.unmount();
  }
  delete globalThis.webtoonOpeningTestReader;
  delete globalThis.webtoonOpeningTestDecode;
});

test('无预设尺寸 EPUB 漫画在第 30 页（大于窗口阈值 18）重开时不死锁且优先解码目标页附近', async () => {
  resetTestEnv();
  const book = makeMangaBook(50, false);
  globalThis.webtoonOpeningTestReader = makeReaderState(book, 30);
  const decoded = [];
  globalThis.webtoonOpeningTestDecode = async (imgEl, pageObj) => {
    const idx = pageObj.nativeIndex;
    decoded.push(idx);
    await Promise.resolve();
    imgEl.setAttribute('src', `blob:page-${idx}`);
    Object.defineProperty(imgEl, 'complete', { value: true, configurable: true });
    Object.defineProperty(imgEl, 'naturalWidth', { value: 800, configurable: true });
    Object.defineProperty(imgEl, 'naturalHeight', { value: 1200, configurable: true });
    return true;
  };

  const events = [];
  const Host = {
    render() {
      return h(WebtoonView, {
        opening: true,
        onFirstFrame: (b, ready, cover) => events.push({ book: b, ready, cover })
      });
    }
  };
  const app = createApp(Host);
  app.mount('#app');
  try {
    await flushMicrotasks(30);
    assert.equal(events.length, 1, '无预设尺寸从第 30 页重开必须能结束开屏');
    assert.equal(events[0].ready, true);
    assert.equal(decoded[0], 30, '必须先解码目标页 30');
    assert.ok(!decoded.includes(0), '不应回退到卷首解码第 0 页');
    assert.ok(decoded.length <= 4, `只需撑开视口附近的少量页即可开屏，实际解码了 ${decoded.length} 页: ${decoded}`);
  } finally {
    app.unmount();
  }
  delete globalThis.webtoonOpeningTestReader;
  delete globalThis.webtoonOpeningTestDecode;
});

test('旧版 Android WebView 不支持 behavior="instant" 时漫画与小说条漫恢复进度不抛异常', async () => {
  for (const mode of ['manga', 'novel']) {
    resetTestEnv({ throwOnInstant: true });
    const book = mode === 'manga'
      ? makeMangaBook(40, true)
      : { id: 'novel-1', type: 'novel', format: 'epub', title: 'Novel' };
    const state = makeReaderState(book, 12);
    if (mode === 'novel') {
      state.activePages = Array.from({ length: 20 }, (_, i) => ({
        pageNumber: i + 1,
        chapterIndex: i,
        title: `章 ${i + 1}`,
        html: '<p>正文</p>'
      }));
    }
    globalThis.webtoonOpeningTestReader = state;
    globalThis.webtoonOpeningTestDecode = async (imgEl, pageObj) => {
      imgEl.setAttribute('src', `asset://localhost/${pageObj.nativeIndex}.webp`);
      Object.defineProperty(imgEl, 'complete', { value: true, configurable: true });
      Object.defineProperty(imgEl, 'naturalWidth', { value: 800, configurable: true });
      Object.defineProperty(imgEl, 'naturalHeight', { value: 1200, configurable: true });
      return true;
    };

    const events = [];
    const Host = {
      render() {
        return h(WebtoonView, {
          opening: true,
          onFirstFrame: (b, ready, cover) => events.push({ book: b, ready, cover })
        });
      }
    };
    const app = createApp(Host);
    app.mount('#app');
    try {
      await flushMicrotasks(15);
      assert.equal(events.length, 1, `${mode} 模式禁用 behavior="instant" 时仍应完成首帧报告`);
      assert.equal(events[0].ready, true);
    } finally {
      app.unmount();
    }
  }
  delete globalThis.webtoonOpeningTestReader;
  delete globalThis.webtoonOpeningTestDecode;
});

test('超长条漫只挂载可视窗口，跨段跳页和滑条仍指向整卷', async () => {
  resetTestEnv();
  const book = makeMangaBook(13000, true);
  for (const item of book.pageItems) item.imageHeight = 8000;
  for (const item of book.pageItems.slice(-4)) {
    item.imageWidth = 0;
    item.imageHeight = 0;
  }
  const state = makeReaderState(book, 9400, { webtoonFit: 'wide' });
  globalThis.webtoonOpeningTestReader = state;
  globalThis.webtoonOpeningTestDecode = async (imgEl, item) => {
    imgEl.setAttribute('src', `blob:page-${item.nativeIndex}`);
    Object.defineProperties(imgEl, {
      complete: { value: true },
      naturalWidth: { value: 800 },
      naturalHeight: { value: item.nativeIndex >= 12996 ? 300 : 8000 }
    });
    return true;
  };
  const app = createApp({ render: () => h(WebtoonView, { opening: false }) });
  app.mount('#app');
  try {
    await flushMicrotasks(20);
    const root = document.querySelector('[data-reader-scroll]');
    const pages = () => root.querySelectorAll('.webtoon-page');
    const inWindow = index => !!root.querySelector(`#webtoon-page-${index}`);
    assert.equal(state.currentIndex, 9400);
    assert.ok(inWindow(9400) && pages().length <= 20);
    assert.ok(root.scrollHeight < 17_000_000);

    state.webtoonScrollTo(100);
    await flushMicrotasks(20);
    assert.equal(state.currentIndex, 100);
    assert.ok(inWindow(100) && !inWindow(9400));

    state.webtoonScrollToRatio(1);
    await flushMicrotasks(20);
    assert.equal(state.currentIndex, 12999);
    assert.ok(inWindow(12999) && pages().length <= 20);
    assert.equal(state.webtoonScrollRatio, 1);
    assert.equal(state.webtoonBounds.atEnd, true);
  } finally {
    app.unmount();
    delete globalThis.webtoonOpeningTestReader;
    delete globalThis.webtoonOpeningTestDecode;
  }
});

test('ReaderModal 在 WebtoonView 挂载时已解除外层 display: none 隐藏', async () => {
  globalThis.modalTestReader = reactive({
    currentBook: null,
    openingBook: false,
    openError: '',
    currentCollection: null,
    atFirstPage: true,
    atLastPage: false,
    layoutConfig: { direction: 'vertical', spread: 1 },
    isNavigationInverted: () => false,
    startReadingTime() {}
  });
  let layerDisplayInOnMounted = 'not-mounted';
  globalThis.modalTestWebtoonStub = {
    setup() {
      onMounted(() => {
        const layer = document.querySelector('.reader-dismiss-layer');
        layerDisplayInOnMounted = layer ? layer.style.display : 'missing';
      });
      return () => h('div', { class: 'webtoon-stub' });
    }
  };

  const app = createApp(ReaderModal, { opening: true, nativePredictiveBackSupported: true });
  app.mount('#app');
  try {
    const layer = document.querySelector('.reader-dismiss-layer');
    assert.equal(layer.style.display, 'none', '无打开书籍时遮罩层应保持 display: none');

    globalThis.modalTestReader.currentBook = makeMangaBook(10, true);
    await nextTick();
    assert.equal(layerDisplayInOnMounted, '', '子视图 onMounted 执行时外层遮罩不能仍处于 display: none');

    globalThis.modalTestReader.currentBook = null;
    await nextTick();
    assert.equal(layer.style.display, 'none', '退出书籍后外层遮罩恢复 display: none');
  } finally {
    app.unmount();
  }
  delete globalThis.modalTestReader;
  delete globalThis.modalTestWebtoonStub;
});

test('流式 EPUB 在纵向滚动视图挂载 Shadow DOM，注入原书样式，并支持链接点击与锚点跳转', async () => {
  resetTestEnv();
  const book = {
    id: 'epub-shadow-scroll',
    type: 'novel',
    format: 'epub',
    title: 'Shadow EPUB',
    epubStyleSheets: {
      'Styles/book.css': '.epub-doc p.verse { text-indent: 0; color: #555; }'
    },
    chapters: [
      {
        title: '序章',
        sourcePath: 'Text/c0.xhtml',
        stylePaths: ['Styles/book.css'],
        htmlContent: '<p>普通排版</p>',
        shadowHtml: '<p class="verse">原书段落</p><p><a id="jump" href="c1.xhtml#note1">去脚注</a></p>'
      },
      {
        title: '第一章',
        sourcePath: 'Text/c1.xhtml',
        stylePaths: ['Styles/book.css'],
        htmlContent: '<p>正文</p>',
        shadowHtml: '<p id="note1">[1] 脚注正文</p>'
      }
    ]
  };
  const linkCalls = [];
  const state = makeReaderState(book, 0);
  state.activePages = book.chapters.map((chap, idx) => ({
    pageNumber: idx + 1,
    chapterIndex: idx,
    title: chap.title,
    html: chap.htmlContent,
    shadowHtml: chap.shadowHtml
  }));
  state.followEpubLink = (href, chapterIndex) => linkCalls.push({ href, chapterIndex });
  globalThis.webtoonOpeningTestReader = state;

  const app = createApp({ render: () => h(WebtoonView, { opening: false }) });
  app.mount('#app');
  try {
    await nextTick();
    const sections = document.querySelectorAll('section[data-novel-section]');
    assert.equal(sections.length, 2);
    assert.equal(document.querySelectorAll('.epub-content').length, 0, '具备 shadowHtml 的章节应走 Shadow DOM 而非 .epub-content');
    const hosts = document.querySelectorAll('.epub-shadow-host.epub-scroll-host');
    assert.equal(hosts.length, 2);

    const shadow0 = hosts[0].shadowRoot;
    assert.ok(shadow0, '应创建 open ShadowRoot');
    assert.ok(shadow0.querySelector('.epub-doc p.verse'));
    assert.equal(shadow0.querySelector('.epub-viewport'), null, '滚动模式不套分页 .epub-viewport');
    const bookStyleText = Array.from(shadow0.querySelectorAll('style[data-epub-layer^="book-"]')).map(el => el.textContent).join('\n');
    assert.match(bookStyleText, /p\.verse/);

    // 点击 Shadow DOM 内链接应通过 composedPath() 命中并调用 followEpubLink
    const link = shadow0.querySelector('a#jump');
    const clickEv = new window.MouseEvent('click', { bubbles: true, cancelable: true, composed: true });
    link.dispatchEvent(clickEv);
    assert.equal(clickEv.defaultPrevented, true);
    assert.deepEqual(linkCalls, [{ href: 'c1.xhtml#note1', chapterIndex: 0 }]);

    // webtoonScrollTo 应穿透 Shadow DOM 定位目标 id 并滚动过去
    const shadow1 = hosts[1].shadowRoot;
    const anchor = shadow1.querySelector('#note1');
    anchor.getBoundingClientRect = () => ({ top: 420, bottom: 440, height: 20, left: 0, right: 300, width: 300 });
    const root = document.querySelector('[data-reader-scroll]');
    root.scrollTop = 0;
    state.webtoonScrollTo(1, 'note1');
    assert.equal(root.scrollTop, 420);

    // 关闭跟随原书排版后切回 .epub-content 统一排版，重新开启后恢复 .epub-shadow-host
    state.layoutConfig.followBookLayout = false;
    await nextTick();
    assert.equal(document.querySelectorAll('.epub-shadow-host').length, 0);
    assert.equal(document.querySelectorAll('.epub-content').length, 2);

    state.layoutConfig.followBookLayout = true;
    await nextTick();
    assert.equal(document.querySelectorAll('.epub-shadow-host.epub-scroll-host').length, 2);
    assert.equal(document.querySelectorAll('.epub-content').length, 0);
  } finally {
    app.unmount();
    delete globalThis.webtoonOpeningTestReader;
  }
});

test('条漫开屏时页面解码悬挂但图已加载完成，仍必须补报首帧而不是等到 App 超时兜底', async () => {
  for (const initialIndex of [0, 20]) {
    resetTestEnv();
    const book = makeMangaBook(50, false);
    globalThis.webtoonOpeningTestReader = makeReaderState(book, initialIndex);
    globalThis.webtoonOpeningTestDecode = async (imgEl, pageObj) => {
      const idx = pageObj.nativeIndex;
      imgEl.setAttribute('src', `blob:page-${idx}`);
      Object.defineProperty(imgEl, 'complete', { value: true, configurable: true });
      Object.defineProperty(imgEl, 'naturalWidth', { value: 800, configurable: true });
      Object.defineProperty(imgEl, 'naturalHeight', { value: 1200, configurable: true });
      // 模拟 WKWebView 上 img.decode() 永不结算：像素已经可用，但 Promise 不返回
      if (idx === initialIndex) return new Promise(() => {});
      return true;
    };

    const events = [];
    const Host = {
      render() {
        return h(WebtoonView, {
          opening: true,
          onFirstFrame: (b, ready, cover) => events.push({ book: b, ready, cover })
        });
      }
    };
    const app = createApp(Host);
    app.mount('#app');
    try {
      await flushMicrotasks(10);
      assert.equal(events.length, 0, '解码悬挂期间不应误报首帧');
      await new Promise(resolve => setTimeout(resolve, 600));
      await flushMicrotasks(8);
      assert.equal(events.length, 1, `initialIndex=${initialIndex} 图已可显示时必须补报首帧，不能死等到 15 秒兜底`);
      assert.equal(events[0].ready, true);
    } finally {
      app.unmount();
    }
  }
  delete globalThis.webtoonOpeningTestReader;
  delete globalThis.webtoonOpeningTestDecode;
});
