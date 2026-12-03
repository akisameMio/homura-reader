import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';
import { transform } from 'esbuild';

const { window } = new JSDOM('<div id="app"></div>');
Object.assign(globalThis, {
  window,
  document: window.document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  SVGElement: window.SVGElement,
  Node: window.Node,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: callback => setTimeout(callback, 0),
  cancelAnimationFrame: clearTimeout
});
window.matchMedia = () => ({ matches: true });

const { createApp, h, nextTick, reactive } = await import('vue');
const { createPinia, setActivePinia } = await import('pinia');
const { useUiStore } = await import('../src/stores/ui.ts');
const require = createRequire(import.meta.url);

async function compileFooter() {
  const source = await readFile(new URL('../src/components/ReaderFooter.vue', import.meta.url), 'utf8');
  const { descriptor } = parse(source);
  let compiled = compileScript(descriptor, { id: 'ReaderFooter', inlineTemplate: true }).content;
  compiled = compiled.replace(/from ["']vue["']/g, `from '${pathToFileURL(require.resolve('vue')).href}'`);
  compiled = compiled.replace("import MdIcon from './MdIcon.vue';", 'const MdIcon = { render: () => null };');
  compiled = compiled.replace("import { useReaderStore } from '../stores/reader.ts';", 'const useReaderStore = () => globalThis.footerTestReader;');
  compiled = compiled.replace("import { isAndroid } from '../services/platform.ts';", 'const isAndroid = false;');
  compiled = compiled.replaceAll("'../stores/ui.ts'", `'${new URL('../src/stores/ui.ts', import.meta.url).href}'`);
  compiled = compiled.replaceAll("'../services/readerLayout.ts'", `'${new URL('../src/services/readerLayout.ts', import.meta.url).href}'`);
  compiled = compiled.replaceAll("'../composables/useI18n.ts'", `'${new URL('../src/composables/useI18n.ts', import.meta.url).href}'`);
  const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
  return `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
}

const { default: ReaderFooter } = await import(await compileFooter());

function createPages(count = 101) {
  return Array.from({ length: count }, (_, idx) => {
    const chapterIndex = idx < 25 ? 0 : idx < 60 ? 1 : 2;
    return {
      pageNumber: idx + 1,
      chapterIndex,
      title: `第 ${chapterIndex + 1} 章`
    };
  });
}

function dispatchPointer(target, type, {
  pointerType = 'mouse',
  pointerId = 1,
  clientX = 0,
  clientY = 0,
  button = 0,
  bubbles = true
} = {}) {
  const event = new window.Event(type, { bubbles, cancelable: true });
  Object.assign(event, { pointerType, pointerId, clientX, clientY, button });
  target.dispatchEvent(event);
  return event;
}

async function mountFooter({
  pages = createPages(),
  currentIndex = 0,
  paginationPending = false,
  chapters = undefined
} = {}) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const ui = useUiStore();
  ui.readerChromeVisible = true;
  ui.readerChromeEngaged = true;

  const jumps = [];
  const reader = reactive({
    currentBook: {
      id: 'book-1',
      title: '测试小说',
      type: 'novel',
      chapters
    },
    activePages: pages,
    currentIndex,
    paginationPending,
    progressPointerActive: false,
    effectiveDouble: false,
    layoutConfig: { direction: 'ltr' },
    silentRemapCount: 0,
    previousLocation: null,
    canReturnToPreviousLocation: false,
    getSpreadPair(index) {
      const page = this.activePages[index];
      return page ? [page] : [];
    },
    jumpToPage(index) {
      jumps.push(index);
      this.currentIndex = index;
    },
    returnToPreviousLocation() {}
  });
  globalThis.footerTestReader = reader;

  const app = createApp({ render: () => h(ReaderFooter) });
  app.use(pinia);
  app.mount('#app');
  await nextTick();

  const track = document.querySelector('.md-reader-footer-track');
  const range = document.querySelector('.md-reader-footer-range');
  assert.ok(track);
  assert.ok(range);
  range.getBoundingClientRect = () => ({
    left: 100,
    right: 1100,
    width: 1000,
    top: 0,
    bottom: 30,
    height: 30,
    x: 100,
    y: 0,
    toJSON() {}
  });

  return {
    ui,
    reader,
    jumps,
    track,
    range,
    cleanup() {
      app.unmount();
      document.body.innerHTML = '<div id="app"></div>';
    }
  };
}

test('鼠标点击章节分隔线附近时自动吸附到章节起始页', async () => {
  // maxIndex = 100, 第 2 章起始页 index = 25 -> 25% -> clientX = 350
  const ctx = await mountFooter();
  try {
    // 距离分隔线 +6px（在 ±8px 吸附半径内），模拟原生 range 触发了偏移到 26 的 input
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 356, clientY: 15 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-scrubbing'), true);

    ctx.range.value = '26';
    ctx.range.dispatchEvent(new window.Event('input', { bubbles: true }));
    await nextTick();

    dispatchPointer(window, 'pointerup', { clientX: 356, clientY: 15 });
    await nextTick();

    assert.deepEqual(ctx.jumps, [25]);
    assert.equal(ctx.reader.currentIndex, 25);
    assert.equal(ctx.range.value, '25');
  } finally {
    ctx.cleanup();
  }
});

test('鼠标点击远离章节分隔线时不吸附，跳转到实际点击页', async () => {
  const ctx = await mountFooter();
  try {
    // clientX = 450 (35%)，远离 25% (350px) 和 60% (700px)
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 450, clientY: 15 });
    ctx.range.value = '35';
    ctx.range.dispatchEvent(new window.Event('input', { bubbles: true }));
    dispatchPointer(window, 'pointerup', { clientX: 450, clientY: 15 });
    await nextTick();

    assert.deepEqual(ctx.jumps, [35]);
    assert.equal(ctx.reader.currentIndex, 35);
  } finally {
    ctx.cleanup();
  }
});

test('鼠标在章节分隔线上按下并长按拖动时取消吸附，松手落在拖动位置', async () => {
  const ctx = await mountFooter();
  try {
    // 在第 2 章刻度 (350px, index 25) 按下，然后拖到 703px（靠近第 3 章 700px 但处于拖动状态）
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 350, clientY: 15 });
    await nextTick();

    dispatchPointer(window, 'pointermove', { clientX: 703, clientY: 15 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-dragging'), true);

    ctx.range.value = '60.3';
    ctx.range.dispatchEvent(new window.Event('input', { bubbles: true }));
    dispatchPointer(window, 'pointerup', { clientX: 703, clientY: 15 });
    await nextTick();

    // 703px 在拖拽后应按实际拖拽位置落到 60 页（或 40 等非吸附值）；再测拖到 60.8 对应 61 页确认不会吸到 60
    assert.deepEqual(ctx.jumps, [60]);

    ctx.jumps.length = 0;
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 350, clientY: 15 });
    dispatchPointer(window, 'pointermove', { clientX: 708, clientY: 15 });
    ctx.range.value = '60.8';
    ctx.range.dispatchEvent(new window.Event('input', { bubbles: true }));
    dispatchPointer(window, 'pointerup', { clientX: 708, clientY: 15 });
    await nextTick();

    assert.deepEqual(ctx.jumps, [61]);
  } finally {
    ctx.cleanup();
  }
});

test('鼠标从空白处按下并拖过章节分隔线时不吸附', async () => {
  const ctx = await mountFooter();
  try {
    // 10% (200px) 按下，拖过 25% (350px)，停在 254px (25.4%) 后再微移到 256px (25.6% -> index 26)
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 200, clientY: 15 });
    dispatchPointer(window, 'pointermove', { clientX: 350, clientY: 15 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-dragging'), true);

    dispatchPointer(window, 'pointermove', { clientX: 356, clientY: 15 });
    ctx.range.value = '25.6';
    ctx.range.dispatchEvent(new window.Event('input', { bubbles: true }));
    dispatchPointer(window, 'pointerup', { clientX: 356, clientY: 15 });
    await nextTick();

    assert.deepEqual(ctx.jumps, [26]);
  } finally {
    ctx.cleanup();
  }
});

test('鼠标悬停章节分隔线高亮目标刻度，离开或拖动时取消高亮', async () => {
  const ctx = await mountFooter();
  try {
    dispatchPointer(ctx.track, 'pointerenter', { clientX: 353, clientY: 15 });
    await nextTick();
    const ticks = [...document.querySelectorAll('.md-reader-footer-tick')];
    assert.equal(ticks.length, 2);
    assert.equal(ticks[0].classList.contains('is-snap-target'), true);
    assert.equal(ticks[1].classList.contains('is-snap-target'), false);

    // 移开到空白区
    dispatchPointer(ctx.track, 'pointermove', { clientX: 500, clientY: 15 });
    await nextTick();
    assert.equal(ticks[0].classList.contains('is-snap-target'), false);

    // 在刻度上按下并拖动，拖动时清除高亮
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 350, clientY: 15 });
    await nextTick();
    assert.equal(ticks[0].classList.contains('is-snap-target'), true);

    dispatchPointer(window, 'pointermove', { clientX: 360, clientY: 15 });
    await nextTick();
    assert.equal(ticks[0].classList.contains('is-snap-target'), false);

    dispatchPointer(window, 'pointerup', { clientX: 360, clientY: 15 });
    await nextTick();
  } finally {
    ctx.cleanup();
  }
});

test('增量分页进行中点击字符权重刻度也能直接吸附到对应章节首末页', async () => {
  // 3 章字符长度相同：第 1 章 0..33%，第 2 章 33.3%..66.7%，第 3 章 66.7%..100%
  // 假设第 0 章已分出 5 页，第 1 章 1 页(provisional)，第 2 章 1 页(provisional)
  const pages = [
    { pageNumber: 1, chapterIndex: 0, title: '第 1 章' },
    { pageNumber: 2, chapterIndex: 0, title: '第 1 章' },
    { pageNumber: 3, chapterIndex: 0, title: '第 1 章' },
    { pageNumber: 4, chapterIndex: 0, title: '第 1 章' },
    { pageNumber: 5, chapterIndex: 0, title: '第 1 章' },
    { pageNumber: 6, chapterIndex: 1, title: '第 2 章', provisional: true },
    { pageNumber: 7, chapterIndex: 2, title: '第 3 章', provisional: true }
  ];
  const chapters = [
    { title: '第 1 章', htmlContent: 'a'.repeat(100) },
    { title: '第 2 章', htmlContent: 'b'.repeat(100) },
    { title: '第 3 章', htmlContent: 'c'.repeat(100) }
  ];
  const ctx = await mountFooter({ pages, paginationPending: true, chapters });
  try {
    // 第 2 章刻度在 33.3% -> 100 + 333 = 433px，点击 435px 应跳到 activePages[5]
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 435, clientY: 15 });
    ctx.range.value = '2';
    ctx.range.dispatchEvent(new window.Event('input', { bubbles: true }));
    dispatchPointer(window, 'pointerup', { clientX: 435, clientY: 15 });
    await nextTick();

    assert.deepEqual(ctx.jumps, [5]);
  } finally {
    ctx.cleanup();
  }
});

test('鼠标右键点击进度滑条不会触发吸附或跳转', async () => {
  const ctx = await mountFooter();
  try {
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 350, clientY: 15, button: 2 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-scrubbing'), false);
    assert.equal(ctx.reader.progressPointerActive, false);
    assert.deepEqual(ctx.jumps, []);
  } finally {
    ctx.cleanup();
  }
});
