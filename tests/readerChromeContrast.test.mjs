import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) return { url: 'data:text/javascript,export default "worker.js"', shortCircuit: true };
    return nextResolve(specifier, context);
  }
});

const { window } = new JSDOM('<div id="app"></div>', { url: 'http://localhost/' });
const rafQueue = new Map();
let rafId = 0;

Object.assign(globalThis, {
  window,
  document: window.document,
  localStorage: window.localStorage,
  Node: window.Node,
  NodeFilter: window.NodeFilter,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  getComputedStyle: window.getComputedStyle.bind(window),
  ResizeObserver: class ResizeObserver {
    observe() {}
    disconnect() {}
  },
  requestAnimationFrame: callback => {
    const id = ++rafId;
    rafQueue.set(id, callback);
    return id;
  },
  cancelAnimationFrame: id => {
    rafQueue.delete(id);
  }
});

window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const { createApp, h, shallowRef, nextTick } = await import('vue');
const { createPinia, disposePinia } = await import('pinia');
const { useReaderStore } = await import('../src/stores/reader.ts');
const { useThemeStore } = await import('../src/stores/theme.ts');
const { useUiStore } = await import('../src/stores/ui.ts');
const {
  parseOpaqueRgb,
  resolvePaperSurface,
  resolvePaperRgb,
  useReaderChromeContrast
} = await import('../src/composables/useReaderChromeContrast.ts');

function flushRaf() {
  const callbacks = [...rafQueue.values()];
  rafQueue.clear();
  for (const callback of callbacks) callback(0);
}

function setBounds(el, bounds = { left: 16, top: 16, width: 36, height: 36, right: 52, bottom: 52 }) {
  el.getBoundingClientRect = () => bounds;
}

function createReaderSurfaceTree({ surfaceBg = 'rgb(232, 240, 225)', contentBg = 'rgba(0, 0, 0, 0)', rootBg = 'rgb(232, 240, 225)' } = {}) {
  const root = document.createElement('div');
  root.className = 'reader-dismiss-layer reader-surface';
  root.style.backgroundColor = rootBg;

  const clip = document.createElement('div');
  clip.className = 'reader-morph-clip';

  const surface = document.createElement('div');
  surface.className = 'reader-morph-surface';
  surface.style.backgroundColor = surfaceBg;

  const content = document.createElement('div');
  content.className = 'reader-morph-content';
  content.style.backgroundColor = contentBg;

  const viewport = document.createElement('div');
  setBounds(viewport, { left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800 });

  const topbar = document.createElement('div');
  topbar.className = 'md-reader-topbar';
  const backButton = document.createElement('button');
  backButton.className = 'md-icon-button';
  setBounds(backButton, { left: 20, top: 16, width: 36, height: 36, right: 56, bottom: 52 });
  const titleEl = document.createElement('p');
  titleEl.className = 'md-reader-topbar-title';
  titleEl.textContent = 'Test PDF';
  setBounds(titleEl, { left: 500, top: 14, width: 200, height: 18, right: 700, bottom: 32 });
  const chapterEl = document.createElement('p');
  chapterEl.className = 'md-reader-topbar-chapter';
  chapterEl.textContent = 'Chapter 1';
  setBounds(chapterEl, { left: 520, top: 34, width: 160, height: 15, right: 680, bottom: 49 });
  topbar.append(backButton, titleEl, chapterEl);

  const prevArrow = document.createElement('button');
  prevArrow.className = 'reader-page-arrow is-prev';
  setBounds(prevArrow, { left: 8, top: 352, width: 44, height: 96, right: 52, bottom: 448 });

  viewport.append(topbar, prevArrow);
  content.appendChild(viewport);
  clip.append(surface, content);
  root.appendChild(clip);
  document.body.appendChild(root);

  return { root, surface, content, viewport, backButton, titleEl, chapterEl, prevArrow };
}

test('parseOpaqueRgb 忽略透明色并正确解析不透明 RGB 颜色', () => {
  assert.equal(parseOpaqueRgb('transparent'), null);
  assert.equal(parseOpaqueRgb('rgba(0, 0, 0, 0)'), null);
  assert.equal(parseOpaqueRgb('rgb(0 0 0 / 0)'), null);
  assert.equal(parseOpaqueRgb(''), null);
  assert.deepEqual(parseOpaqueRgb('rgb(232, 240, 225)'), [232, 240, 225]);
  assert.deepEqual(parseOpaqueRgb('rgb(15, 17, 21)'), [15, 17, 21]);
  assert.deepEqual(parseOpaqueRgb('rgba(244, 232, 211, 0.9)'), [244, 232, 211]);
});

test('resolvePaperSurface 与 resolvePaperRgb 能穿透透明的 reader-morph-content 找到真实纸面背景', () => {
  const { root, surface, viewport } = createReaderSurfaceTree({
    surfaceBg: 'rgb(232, 240, 225)',
    contentBg: 'rgba(0, 0, 0, 0)',
    rootBg: 'rgba(0, 0, 0, 0)'
  });
  try {
    assert.equal(resolvePaperSurface(viewport, surface), surface);
    assert.equal(resolvePaperSurface(viewport), surface);
    assert.deepEqual(resolvePaperRgb(viewport, surface), [232, 240, 225]);
    assert.deepEqual(resolvePaperRgb(viewport), [232, 240, 225]);
  } finally {
    root.remove();
  }
});

test('useReaderChromeContrast 在浅色护眼绿纸面上将留白区控件设为黑色并在切到暗色纸面后反白', async () => {
  localStorage.clear();
  rafQueue.clear();
  const pinia = createPinia();
  const { root, surface, viewport, backButton, titleEl, chapterEl, prevArrow } = createReaderSurfaceTree({
    surfaceBg: 'rgb(232, 240, 225)',
    contentBg: 'rgba(0, 0, 0, 0)',
    rootBg: 'rgba(0, 0, 0, 0)'
  });

  const viewportRef = shallowRef(null);
  const surfaceRef = shallowRef(null);

  const app = createApp({
    setup() {
      useReaderChromeContrast(viewportRef, () => false, surfaceRef);
      return () => h('div');
    }
  });
  app.use(pinia);
  app.mount('#app');

  try {
    const reader = useReaderStore(pinia);
    const theme = useThemeStore(pinia);
    const ui = useUiStore(pinia);

    theme.setReaderSurfaceMode('green');
    reader.currentBook = { id: 'pdf-1', type: 'manga', format: 'pdf', title: 'Test PDF' };
    ui.readerChromeVisible = true;
    surfaceRef.value = surface;
    viewportRef.value = viewport;

    await nextTick();
    flushRaf();

    assert.equal(backButton.dataset.readerContrast, 'black');
    assert.equal(titleEl.dataset.readerContrast, 'black');
    assert.equal(chapterEl.dataset.readerContrast, 'black');
    assert.equal(prevArrow.dataset.readerContrast, 'black');

    surface.style.backgroundColor = 'rgb(15, 17, 21)';
    const transitionEnd = new window.Event('transitionend');
    Object.defineProperty(transitionEnd, 'propertyName', { value: 'background-color' });
    surface.dispatchEvent(transitionEnd);
    flushRaf();

    assert.equal(backButton.dataset.readerContrast, 'white');
    assert.equal(titleEl.dataset.readerContrast, 'white');
    assert.equal(chapterEl.dataset.readerContrast, 'white');
    assert.equal(prevArrow.dataset.readerContrast, 'white');
  } finally {
    app.unmount();
    disposePinia(pinia);
    root.remove();
    rafQueue.clear();
  }
});
