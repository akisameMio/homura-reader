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
const rafCallbacks = new Map();
let rafId = 0;

Object.assign(globalThis, {
  window,
  document: window.document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  Node: window.Node,
  requestAnimationFrame(cb) {
    const id = ++rafId;
    rafCallbacks.set(id, cb);
    return id;
  },
  cancelAnimationFrame(id) {
    rafCallbacks.delete(id);
  }
});

window.matchMedia = () => ({ matches: false });
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};

function flushRaf() {
  const pending = [...rafCallbacks.entries()];
  rafCallbacks.clear();
  for (const [, cb] of pending) cb(performance.now());
}

const { createApp, reactive, shallowReactive, h, nextTick } = await import('vue');
const require = createRequire(import.meta.url);
const source = await readFile(new URL('../src/components/PaginatedView.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
let compiled = compileScript(descriptor, { id: 'paginated-tts-highlight-test', inlineTemplate: true }).content;
compiled = compiled.replace(/from ["']vue["']/g, `from '${pathToFileURL(require.resolve('vue')).href}'`);
compiled = compiled.replace("import MdFadeText from './MdFadeText.vue';", MD_FADE_TEXT_STUB);
for (const [name, store] of [['Reader', 'reader'], ['Theme', 'theme'], ['Ui', 'ui'], ['Tts', 'tts']]) {
  compiled = compiled.replace(
    new RegExp(`import \\{ use${name}Store \\} from [^;]+;`),
    `const use${name}Store = () => globalThis.__ttsHighlightTest.${store};`
  );
}
compiled = compiled.replace(
  /import \{ useViewport \} from [^;]+;/,
  'const useViewport = () => ({ isCompact: computed(() => false) });'
);
compiled = compiled.replace(
  "import NovelCard from './NovelCard.vue';",
  `const NovelCard = {
    props: ['page', 'activeSlot'],
    template: '<article class="reader-page"><div class="reader-page-flow epub-content md-reader-prose" :data-chapter-index="page.chapterIndex"><p><span data-homura-tts-wrap="1" data-homura-tts-active="1">斗真不禁哑口无言。</span></p><p>下一段文本。</p></div></article>'
  };`
);
compiled = compiled.replace("import ReaderFooter from './ReaderFooter.vue';", 'const ReaderFooter = { render: () => null };');
compiled = compiled.replace("import TtsContextMenu from './TtsContextMenu.vue';", 'const TtsContextMenu = { render: () => null };');
compiled = compiled.replace(
  "import TtsHoverPreviewOverlay from './TtsHoverPreviewOverlay.vue';",
  `const TtsHoverPreviewOverlay = {
    props: ['rects', 'previewKey', 'variant', 'immediate'],
    setup(props) {
      return () => {
        if (props.variant === 'active') {
          globalThis.__ttsHighlightTest.lastActive = {
            key: props.previewKey,
            rects: props.rects
          };
        }
        return null;
      };
    }
  };`
);
compiled = compiled.replace(/from '(\.\.\/[^']+\.ts)'/g, (_, path) => `from '${new URL('../src/components/' + path, import.meta.url).href}'`);
const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
const { default: PaginatedView } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

async function flush() {
  for (let i = 0; i < 8; i++) await nextTick();
}

async function fixture(run) {
  rafCallbacks.clear();
  const reader = shallowReactive({
    currentBook: { id: 'book-1', type: 'novel', format: 'epub' },
    currentIndex: 0,
    activePages: [
      { pageNumber: 1, chapterIndex: 0, html: '<p>斗真不禁哑口无言。</p><p>下一段文本。</p>' },
      { pageNumber: 2, chapterIndex: 0, html: '<p>第二页。</p>' }
    ],
    activeBufferSlot: 0,
    activeTransitionAnims: [],
    renderToken: 0,
    layoutConfig: reactive({ direction: 'ltr', spread: 1, verticalText: false }),
    effectiveDouble: false,
    openingBook: false,
    touchProgress() {},
    handleViewportChange() {},
    isNavigationInverted() { return false; },
    isAtPagedBoundary(forward) { return forward ? this.currentIndex >= this.activePages.length - 1 : this.currentIndex <= 0; },
    getStepSizeForNext() { return 1; },
    getStepSizeForPrev() { return 1; },
    getSpreadPair(index) { return [this.activePages[index]]; }
  });
  const theme = reactive({ transitionStyle: 'fade' });
  let chromeToggleCount = 0;
  const ui = reactive({
    readerDrawerOpen: false,
    readerChromeVisible: false,
    imagePreview: null,
    toggleChrome() {
      chromeToggleCount++;
      this.readerChromeVisible = !this.readerChromeVisible;
    },
    hideChrome() {
      this.readerChromeVisible = false;
    }
  });
  const tts = reactive({
    isActive: true,
    bookId: 'book-1',
    chapterIndex: 0,
    currentText: '斗真不禁哑口无言。',
    followPaused: false,
    settings: { preferRubyText: false },
    setFollowPaused(v) { this.followPaused = v; },
    startFromTextPrefix() {}
  });
  const state = {
    reader,
    theme,
    ui,
    tts,
    lastActive: { key: '', rects: [] },
    get chromeToggleCount() { return chromeToggleCount; }
  };
  globalThis.__ttsHighlightTest = state;

  const app = createApp({ render: () => h(PaginatedView) });
  app.mount('#app');
  await flush();

  const stage = document.querySelector('[data-reader-stage]');
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 });
  const gesture = document.querySelector('.reader-gesture-layer');
  gesture.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 });

  for (const flow of document.querySelectorAll('.reader-page-flow')) {
    flow.getBoundingClientRect = () => ({ left: 40, top: 40, right: 760, bottom: 560, width: 720, height: 520 });
  }
  for (const span of document.querySelectorAll('[data-homura-tts-active]')) {
    span.getClientRects = () => [{ left: 100, top: 200, right: 260, bottom: 224, width: 160, height: 24 }];
    span.getBoundingClientRect = () => ({ left: 100, top: 200, right: 260, bottom: 224, width: 160, height: 24 });
  }

  // Trigger initial highlight sync
  flushRaf();
  await flush();

  const dispatchPointer = (type, opts = {}) => {
    const event = new window.MouseEvent(type, {
      clientX: opts.x ?? 400,
      clientY: opts.y ?? 300,
      button: 0,
      detail: opts.detail ?? 1,
      bubbles: true,
      cancelable: true
    });
    Object.defineProperties(event, {
      pointerType: { value: opts.pointerType ?? 'mouse' },
      pointerId: { value: opts.pointerId ?? 1 },
      isPrimary: { value: true }
    });
    gesture.dispatchEvent(event);
  };

  try {
    await run({ state, dispatchPointer });
  } finally {
    app.unmount();
    delete globalThis.__ttsHighlightTest;
  }
}

test('朗读高亮在跨帧单击正文切换工具栏后不会消失', () => fixture(async ({ state, dispatchPointer }) => {
  assert.equal(state.lastActive.key, '0:斗真不禁哑口无言。');
  assert.equal(state.lastActive.rects.length, 1);

  // 模拟一次跨帧单击（按下期间触发 rAF，随后松手并触发 click）
  dispatchPointer('pointerdown', { pointerType: 'mouse', x: 420, y: 340 });
  flushRaf();
  await flush();
  assert.equal(state.lastActive.rects.length, 1, '按下尚未横向拖动时不应清空朗读高亮');

  dispatchPointer('pointerup', { pointerType: 'mouse', x: 420, y: 340 });
  dispatchPointer('click', { pointerType: 'mouse', x: 420, y: 340, detail: 1 });
  flushRaf();
  await flush();

  assert.equal(state.chromeToggleCount, 1);
  assert.equal(state.lastActive.key, '0:斗真不禁哑口无言。');
  assert.equal(state.lastActive.rects.length, 1, '单击松手并切换工具栏后朗读高亮应保持可见');
}));

test('横向拖拽时隐藏朗读高亮，手势取消后自动恢复', () => fixture(async ({ state, dispatchPointer }) => {
  assert.equal(state.lastActive.rects.length, 1);

  dispatchPointer('pointerdown', { pointerType: 'mouse', x: 400, y: 300 });
  dispatchPointer('pointermove', { pointerType: 'mouse', x: 370, y: 300 });
  await flush();
  assert.equal(state.lastActive.rects.length, 0, '进入横向翻页拖拽后应隐藏朗读高亮');

  dispatchPointer('pointercancel', { pointerType: 'mouse', x: 370, y: 300 });
  flushRaf();
  await flush();
  assert.equal(state.lastActive.key, '0:斗真不禁哑口无言。');
  assert.equal(state.lastActive.rects.length, 1, '取消拖拽后朗读高亮应恢复显示');
}));
