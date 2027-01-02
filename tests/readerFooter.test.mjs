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
  compiled = compiled.replace("import MdFadeText from './MdFadeText.vue';", MD_FADE_TEXT_STUB);
  compiled = compiled.replace("import MdIcon from './MdIcon.vue';", 'const MdIcon = { render: () => null };');
  compiled = compiled.replace("import MdTooltip from './MdTooltip.vue';", 'const MdTooltip = { setup(_, { slots }) { return () => slots.default?.(); } };');
  compiled = compiled.replace("import { useReaderStore } from '../stores/reader.ts';", 'const useReaderStore = () => globalThis.footerTestReader;');
  compiled = compiled.replace("import { useThemeStore } from '../stores/theme.ts';", "const useThemeStore = () => ({ transitionStyle: 'fade' });");
  compiled = compiled.replace("import { useViewport } from '../composables/useViewport.ts';", 'const useViewport = () => ({ isCompact: { value: true } });');
  compiled = compiled.replace("import { useTtsStore } from '../stores/tts.ts';", 'const useTtsStore = () => ({ isActive: false, bookId: "", followPaused: false, setFollowPaused: () => {} });');
  compiled = compiled.replace(
    "import { isAndroid } from '../services/platform.ts';",
    'let isAndroid = false; globalThis.setFooterTestAndroid = v => { isAndroid = Boolean(v); };'
  );
  compiled = compiled.replaceAll("'../stores/ui.ts'", `'${new URL('../src/stores/ui.ts', import.meta.url).href}'`);
  compiled = compiled.replaceAll("'../services/readerLayout.ts'", `'${new URL('../src/services/readerLayout.ts', import.meta.url).href}'`);
  compiled = compiled.replaceAll("'../services/pageTurnGeometry.ts'", `'${new URL('../src/services/pageTurnGeometry.ts', import.meta.url).href}'`);
  compiled = compiled.replaceAll("'../services/spring.ts'", `'${new URL('../src/services/spring.ts', import.meta.url).href}'`);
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
  buttons = undefined,
  bubbles = true
} = {}) {
  const event = new window.Event(type, { bubbles, cancelable: true });
  Object.assign(event, {
    pointerType,
    pointerId,
    clientX,
    clientY,
    button,
    ...(buttons !== undefined ? { buttons } : {})
  });
  target.dispatchEvent(event);
  return event;
}

async function mountFooter({
  pages = createPages(),
  currentIndex = 0,
  paginationPending = false,
  chapters = undefined,
  android = false,
  direction = 'ltr',
  webtoonScrollRatio = null,
  webtoonSectionRatios = []
} = {}) {
  globalThis.setFooterTestAndroid(android);
  const vibrations = [];
  const originalVibrateDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, 'vibrate');
  Object.defineProperty(globalThis.navigator, 'vibrate', {
    value: ms => {
      vibrations.push(ms);
      return true;
    },
    configurable: true,
    writable: true
  });

  const pinia = createPinia();
  setActivePinia(pinia);
  const ui = useUiStore();
  ui.readerChromeVisible = true;
  ui.readerChromeEngaged = true;

  const jumps = [];
  const ratioJumps = [];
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
    layoutConfig: { direction },
    webtoonScrollRatio,
    webtoonSectionRatios,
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
      if (typeof this.webtoonScrollRatio === 'number' && Array.isArray(this.webtoonSectionRatios) && this.webtoonSectionRatios[index] !== undefined) {
        this.webtoonScrollRatio = this.webtoonSectionRatios[index];
      }
    },
    jumpToWebtoonRatio(ratio) {
      ratioJumps.push(ratio);
      this.webtoonScrollRatio = ratio;
      if (Array.isArray(this.webtoonSectionRatios) && this.webtoonSectionRatios.length === this.activePages.length) {
        let idx = 0;
        for (let i = 1; i < this.webtoonSectionRatios.length; i++) {
          if (this.webtoonSectionRatios[i] <= ratio + 1e-4) idx = i;
          else break;
        }
        this.currentIndex = idx;
      }
    },
    returnToPreviousLocation() {}
  });
  globalThis.footerTestReader = reader;

  const app = createApp({ render: () => h(ReaderFooter) });
  app.use(pinia);
  app.mount('#app');
  await nextTick();

  const footer = document.querySelector('.md-reader-footer');
  const track = document.querySelector('.md-reader-footer-track');
  const range = document.querySelector('.md-reader-footer-range');
  assert.ok(footer);
  assert.ok(track);
  assert.ok(range);
  const capturedPointerIds = new Set();
  const captureHistory = [];
  range.setPointerCapture = pointerId => {
    capturedPointerIds.add(pointerId);
    captureHistory.push(['set', pointerId]);
  };
  range.hasPointerCapture = pointerId => capturedPointerIds.has(pointerId);
  range.releasePointerCapture = pointerId => {
    capturedPointerIds.delete(pointerId);
    captureHistory.push(['release', pointerId]);
  };
  range.getBoundingClientRect = () => (direction === 'vertical'
    ? {
        left: 360,
        right: 392,
        width: 32,
        top: 100,
        bottom: 1100,
        height: 1000,
        x: 360,
        y: 100,
        toJSON() {}
      }
    : {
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
    ratioJumps,
    vibrations,
    capturedPointerIds,
    captureHistory,
    footer,
    track,
    range,
    cleanup() {
      app.unmount();
      document.body.innerHTML = '<div id="app"></div>';
      globalThis.setFooterTestAndroid(false);
      if (originalVibrateDesc) {
        Object.defineProperty(globalThis.navigator, 'vibrate', originalVibrateDesc);
      } else {
        delete globalThis.navigator.vibrate;
      }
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

test('安卓端单指触控阻止原生 range 劫持，长按 350ms 捕获指针并触发激活震动', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = await mountFooter({ android: true });
  try {
    const touchEvent = new window.Event('touchstart', { bubbles: true, cancelable: true });
    Object.defineProperty(touchEvent, 'touches', { value: [{ clientX: 200, clientY: 15 }] });
    ctx.range.dispatchEvent(touchEvent);
    assert.equal(touchEvent.defaultPrevented, true);

    dispatchPointer(ctx.range, 'pointerdown', { pointerType: 'touch', pointerId: 7, clientX: 200, clientY: 15 });
    assert.equal(ctx.capturedPointerIds.has(7), true);
    assert.equal(ctx.track.classList.contains('is-scrubbing'), false);

    t.mock.timers.tick(350);
    await nextTick();

    assert.equal(ctx.track.classList.contains('is-scrubbing'), true);
    assert.deepEqual(ctx.vibrations, [12]);

    dispatchPointer(window, 'pointerup', { pointerType: 'touch', pointerId: 7, clientX: 200, clientY: 15 });
    await nextTick();
    assert.equal(ctx.capturedPointerIds.has(7), false);
    assert.deepEqual(ctx.captureHistory, [['set', 7], ['release', 7]]);
  } finally {
    ctx.cleanup();
  }
});

test('安卓端长按拖动到章节刻度附近自动吸附并触发章节震动，滞回内保持吸附不重复震动', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = await mountFooter({ android: true });
  try {
    dispatchPointer(ctx.range, 'pointerdown', { pointerType: 'touch', pointerId: 9, clientX: 200, clientY: 15 });
    t.mock.timers.tick(350);
    await nextTick();
    ctx.vibrations.length = 0;

    // 第 2 章刻度在 25% (350px, index 25)；拖进 ±8px 吸附半径 (356px -> 原本应为 25.6% -> index 26)
    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 9, clientX: 356, clientY: 15 });
    await nextTick();

    const ticks = [...document.querySelectorAll('.md-reader-footer-tick')];
    assert.equal(ctx.track.classList.contains('is-dragging'), true);
    assert.equal(ctx.track.classList.contains('is-snapped'), true);
    assert.equal(ticks[0].classList.contains('is-snap-target'), true);
    assert.equal(ctx.range.value, '25');
    assert.deepEqual(ctx.vibrations, [18]);

    // 在滞回释放半径 ±14px 内微动 (361px)，保持吸附且不再重复震动
    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 9, clientX: 361, clientY: 15 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-snapped'), true);
    assert.equal(ctx.range.value, '25');
    assert.deepEqual(ctx.vibrations, [18]);

    // 松手后提交精确章节起始页
    dispatchPointer(window, 'pointerup', { pointerType: 'touch', pointerId: 9, clientX: 361, clientY: 15 });
    await nextTick();
    assert.deepEqual(ctx.jumps, [25]);
    assert.equal(ctx.track.classList.contains('is-snapped'), false);
    assert.equal(ticks[0].classList.contains('is-snap-target'), false);
  } finally {
    ctx.cleanup();
  }
});

test('安卓端吸附后继续往后拖超出释放半径时取消自动吸附，且拖动状态保持不闪烁', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = await mountFooter({ android: true });
  try {
    dispatchPointer(ctx.range, 'pointerdown', { pointerType: 'touch', pointerId: 11, clientX: 330, clientY: 15 });
    t.mock.timers.tick(350);
    await nextTick();

    // 拖入第 2 章吸附区 (350px)
    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 11, clientX: 355, clientY: 15 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-snapped'), true);
    assert.equal(ctx.track.classList.contains('is-dragging'), true);
    assert.equal(ctx.range.value, '25');

    // 继续拖出 ±14px 释放半径 (366px -> index 27)
    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 11, clientX: 366, clientY: 15 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-snapped'), false);
    assert.equal(ctx.range.value, '26.6');

    // 即使拖回起点 pointerStartX (330px)，is-dragging 仍保持 true
    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 11, clientX: 330, clientY: 15 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-dragging'), true);

    // 再拖到 368px (index 27) 松手提交
    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 11, clientX: 368, clientY: 15 });
    dispatchPointer(window, 'pointerup', { pointerType: 'touch', pointerId: 11, clientX: 368, clientY: 15 });
    await nextTick();
    assert.deepEqual(ctx.jumps, [27]);
  } finally {
    ctx.cleanup();
  }
});

test('安卓端增量分页期间长按和拖动沿用显示的字符权重刻度', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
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
  const ctx = await mountFooter({ pages, paginationPending: true, chapters, android: true });
  try {
    // 第 2 章刻度在 33.3% (433px)
    dispatchPointer(ctx.range, 'pointerdown', { pointerType: 'touch', pointerId: 13, clientX: 436, clientY: 15 });
    t.mock.timers.tick(350);
    await nextTick();

    assert.equal(ctx.track.classList.contains('is-snapped'), true);
    assert.equal(ctx.range.value, '5');
    assert.deepEqual(ctx.vibrations, [18]);

    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 13, clientX: 444, clientY: 15 });
    await nextTick();
    const tick = ctx.track.querySelector('.is-snap-target');
    assert.equal(tick.style.left, '33.3%');
    assert.equal(ctx.range.value, '5');
    assert.deepEqual(ctx.vibrations, [18]);

    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 13, clientX: 580, clientY: 15 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-snapped'), false);
    assert.equal(ctx.range.value, '5');

    dispatchPointer(window, 'pointerup', { pointerType: 'touch', pointerId: 13, clientX: 580, clientY: 15 });
    await nextTick();
    assert.deepEqual(ctx.jumps, [5]);
  } finally {
    ctx.cleanup();
  }
});

test('指针捕获意外丢失时取消触屏拖动并允许重新长按', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = await mountFooter({ android: true });
  try {
    dispatchPointer(ctx.range, 'pointerdown', { pointerType: 'touch', pointerId: 15, clientX: 350, clientY: 15 });
    t.mock.timers.tick(350);
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-snapped'), true);

    ctx.capturedPointerIds.delete(15);
    dispatchPointer(ctx.range, 'lostpointercapture', { pointerType: 'touch', pointerId: 15 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-scrubbing'), false);
    assert.equal(ctx.track.classList.contains('is-snapped'), false);
    assert.equal(ctx.reader.progressPointerActive, false);
    assert.deepEqual(ctx.jumps, []);

    dispatchPointer(ctx.range, 'pointerdown', { pointerType: 'touch', pointerId: 16, clientX: 700, clientY: 15 });
    t.mock.timers.tick(350);
    dispatchPointer(window, 'pointerup', { pointerType: 'touch', pointerId: 16, clientX: 700, clientY: 15 });
    await nextTick();
    assert.deepEqual(ctx.jumps, [60]);
  } finally {
    ctx.cleanup();
  }
});

test('条漫模式将底栏切换为竖向右侧进度条并使用 top 定位章节刻度', async () => {
  const ctx = await mountFooter({ direction: 'vertical' });
  try {
    assert.equal(ctx.footer.classList.contains('is-vertical'), true);
    assert.equal(ctx.range.getAttribute('aria-orientation'), 'vertical');
    const ticks = [...document.querySelectorAll('.md-reader-footer-tick')];
    assert.equal(ticks.length, 2);
    assert.equal(ticks[0].style.top, '25%');
    assert.equal(ticks[0].style.left, '');
    assert.equal(ticks[1].style.top, '60%');
  } finally {
    ctx.cleanup();
  }
});

test('条漫模式鼠标点击章节刻度自动吸附，纵向拖动则不吸附', async () => {
  // 竖向 rect: top=100, height=1000 => 25% 在 clientY=350, 60% 在 clientY=700
  const ctx = await mountFooter({ direction: 'vertical' });
  try {
    // 1. 点击靠近第 2 章刻度 (356px, 在 ±8px 吸附半径内)
    const downOnTick = dispatchPointer(ctx.range, 'pointerdown', { clientX: 376, clientY: 356 });
    assert.equal(downOnTick.defaultPrevented, true);
    dispatchPointer(window, 'pointerup', { clientX: 376, clientY: 356 });
    await nextTick();
    assert.deepEqual(ctx.jumps, [25]);

    // 2. 点击远离刻度 (450px -> 35%)
    ctx.jumps.length = 0;
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 376, clientY: 450 });
    dispatchPointer(window, 'pointerup', { clientX: 376, clientY: 450 });
    await nextTick();
    assert.deepEqual(ctx.jumps, [35]);

    // 3. 在第 2 章刻度上按下并纵向长按拖动到第 3 章刻度附近 (708px -> 60.8% -> 61 页)，取消吸附
    ctx.jumps.length = 0;
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 376, clientY: 350 });
    dispatchPointer(window, 'pointermove', { clientX: 376, clientY: 708 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-dragging'), true);
    dispatchPointer(window, 'pointerup', { clientX: 376, clientY: 708 });
    await nextTick();
    assert.deepEqual(ctx.jumps, [61]);
  } finally {
    ctx.cleanup();
  }
});

test('安卓条漫模式纵向长按拖动到章节刻度附近磁吸震动，继续往下拖取消吸附', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = await mountFooter({ direction: 'vertical', android: true });
  try {
    dispatchPointer(ctx.range, 'pointerdown', { pointerType: 'touch', pointerId: 21, clientX: 376, clientY: 200 });
    t.mock.timers.tick(350);
    await nextTick();
    ctx.vibrations.length = 0;

    // 纵向拖进 25% (350px) 章节刻度 ±8px 半径内
    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 21, clientX: 376, clientY: 356 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-dragging'), true);
    assert.equal(ctx.track.classList.contains('is-snapped'), true);
    assert.equal(ctx.range.value, '25');
    assert.deepEqual(ctx.vibrations, [18]);

    // 滞回内 (361px) 保持吸附且不重复震动
    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 21, clientX: 376, clientY: 361 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-snapped'), true);
    assert.deepEqual(ctx.vibrations, [18]);

    // 继续往下拖超出 ±14px (366px -> index 27) 取消自动吸附
    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 21, clientX: 376, clientY: 366 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-snapped'), false);
    assert.equal(ctx.range.value, '26.6');

    dispatchPointer(window, 'pointerup', { pointerType: 'touch', pointerId: 21, clientX: 376, clientY: 366 });
    await nextTick();
    assert.deepEqual(ctx.jumps, [27]);
  } finally {
    ctx.cleanup();
  }
});

test('条漫模式键盘上下方向键按从上到下步进页码', async () => {
  const ctx = await mountFooter({ direction: 'vertical', currentIndex: 10 });
  try {
    const downEvent = new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    ctx.range.dispatchEvent(downEvent);
    await nextTick();
    assert.equal(ctx.reader.currentIndex, 11);

    const upEvent = new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
    ctx.range.dispatchEvent(upEvent);
    await nextTick();
    assert.equal(ctx.reader.currentIndex, 10);
  } finally {
    ctx.cleanup();
  }
});

test('鼠标悬浮在章节刻度线上时直接显示章节卡片，不移动滑块且不改变阅读位置', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const finishLeave = async () => {
    await nextTick();
    t.mock.timers.tick(1);
    t.mock.timers.tick(1);
    await nextTick();
  };
  const chapters = [{ title: '第 1 章' }, { title: '第 2 章' }, { title: '第 3 章' }];
  const ctx = await mountFooter({ currentIndex: 0, chapters });
  try {
    assert.equal(document.querySelector('.md-reader-footer-bubble'), null);

    // 悬停到第 2 章刻度 (25% -> clientX=350)
    dispatchPointer(ctx.track, 'pointerenter', { clientX: 352, clientY: 15 });
    await nextTick();

    const bubble = document.querySelector('.md-reader-footer-bubble');
    assert.ok(bubble);
    assert.equal(bubble.querySelector('.md-reader-footer-bubble-title')?.textContent, '第 2 章');
    assert.equal(bubble.querySelector('.md-reader-footer-bubble-page')?.textContent, '第 26 / 101 页 · 25%');
    assert.equal(bubble.style.getPropertyValue('--reader-footer-bubble-progress'), '25%');
    assert.equal(ctx.footer.style.getPropertyValue('--reader-footer-progress'), '0%');
    assert.equal(ctx.range.value, '0');
    assert.deepEqual(ctx.jumps, []);

    // 移到空白轨道区域时收起章节卡片
    dispatchPointer(ctx.track, 'pointermove', { clientX: 500, clientY: 15 });
    await finishLeave();
    assert.equal(document.querySelector('.md-reader-footer-bubble'), null);

    // 悬停到第 3 章刻度 (60% -> clientX=700) 再次弹出，离开轨道后收起
    dispatchPointer(ctx.track, 'pointermove', { clientX: 700, clientY: 15 });
    await nextTick();
    const nextBubble = document.querySelector('.md-reader-footer-bubble');
    assert.ok(nextBubble);
    assert.equal(nextBubble.querySelector('.md-reader-footer-bubble-title')?.textContent, '第 3 章');
    assert.equal(nextBubble.style.getPropertyValue('--reader-footer-bubble-progress'), '60%');

    dispatchPointer(ctx.track, 'pointerleave', { clientX: 700, clientY: 50 });
    await finishLeave();
    assert.equal(document.querySelector('.md-reader-footer-bubble'), null);
  } finally {
    ctx.cleanup();
  }
});

test('条漫模式鼠标悬浮在右侧章节刻度线上时同样显示章节卡片', async () => {
  const chapters = [{ title: '第 1 章' }, { title: '第 2 章' }, { title: '第 3 章' }];
  const ctx = await mountFooter({ direction: 'vertical', currentIndex: 10, chapters });
  try {
    // 竖向 rect: top=100, height=1000 => 60% 在 clientY=700
    dispatchPointer(ctx.track, 'pointerenter', { clientX: 376, clientY: 703 });
    await nextTick();

    const bubble = document.querySelector('.md-reader-footer-bubble');
    assert.ok(bubble);
    assert.equal(bubble.querySelector('.md-reader-footer-bubble-title')?.textContent, '第 3 章');
    assert.equal(bubble.querySelector('.md-reader-footer-bubble-page')?.textContent, '第 61 / 101 页 · 60%');
    assert.equal(bubble.style.getPropertyValue('--reader-footer-bubble-progress'), '60%');
    assert.equal(ctx.footer.style.getPropertyValue('--reader-footer-progress'), '10%');
  } finally {
    ctx.cleanup();
  }
});

test('横向模式鼠标左键长按拖动仅靠 window pointermove 连续更新，不会吸在章节刻度上', async () => {
  const ctx = await mountFooter({ android: true });
  try {
    // 1. 按在第 2 章刻度 (350px) 上会阻止原生 range 劫持
    const down = dispatchPointer(ctx.range, 'pointerdown', { clientX: 350, clientY: 15, buttons: 1 });
    assert.equal(down.defaultPrevented, true);
    assert.equal(ctx.capturedPointerIds.size, 0);
    await nextTick();
    assert.equal(ctx.range.value, '25');

    // 2. 不依赖原生 input 事件，直接拖动经过第 3 章刻度附近 (704px -> 60.4% / 708px -> 60.8%)
    dispatchPointer(window, 'pointermove', { clientX: 704, clientY: 15, buttons: 1 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-dragging'), true);
    assert.equal(ctx.track.classList.contains('is-snapped'), false);
    assert.equal(ctx.range.value, '60.4');

    dispatchPointer(window, 'pointermove', { clientX: 708, clientY: 15, buttons: 1 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-snapped'), false);
    assert.equal(ctx.range.value, '60.8');

    dispatchPointer(window, 'pointerup', { clientX: 708, clientY: 15, buttons: 0 });
    await nextTick();
    assert.deepEqual(ctx.jumps, [61]);
  } finally {
    ctx.cleanup();
  }
});

test('非 touch 精确指针（如 pen）走桌面自由拖动，不进入触控长按磁吸分支', async () => {
  const ctx = await mountFooter({ android: true });
  try {
    dispatchPointer(ctx.range, 'pointerdown', { pointerType: 'pen', pointerId: 31, clientX: 200, clientY: 15 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-scrubbing'), true);
    assert.equal(ctx.capturedPointerIds.size, 0);

    // 拖入章节刻度 ±8px 内也不会磁吸
    dispatchPointer(window, 'pointermove', { pointerType: 'pen', pointerId: 31, clientX: 355, clientY: 15 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-snapped'), false);
    assert.equal(ctx.range.value, '25.5');

    dispatchPointer(window, 'pointerup', { pointerType: 'pen', pointerId: 31, clientX: 355, clientY: 15 });
    await nextTick();
    assert.deepEqual(ctx.jumps, [26]);
  } finally {
    ctx.cleanup();
  }
});

test('鼠标在窗口外松开导致 pointermove buttons 为 0 时立即提交并结束拖动', async () => {
  const ctx = await mountFooter();
  try {
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 200, clientY: 15, buttons: 1 });
    dispatchPointer(window, 'pointermove', { clientX: 450, clientY: 15, buttons: 1 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-dragging'), true);

    dispatchPointer(window, 'pointermove', { clientX: 450, clientY: 15, buttons: 0 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-scrubbing'), false);
    assert.equal(ctx.track.classList.contains('is-dragging'), false);
    assert.deepEqual(ctx.jumps, [35]);
  } finally {
    ctx.cleanup();
  }
});

function createVerticalNovelFixture() {
  const pages = Array.from({ length: 12 }, (_, idx) => ({
    pageNumber: idx + 1,
    chapterIndex: idx,
    title: `第 ${idx + 1} 章`
  }));
  const chapters = pages.map(page => ({ title: page.title }));
  const webtoonSectionRatios = [0, 0.08, 0.16, 0.25, 0.34, 0.44, 0.54, 0.64, 0.78, 0.86, 0.92, 0.97];
  return { pages, chapters, webtoonSectionRatios };
}

test('竖向长卷小说使用真实章节滚动比例打点，并按连续比例落点', async () => {
  const { pages, chapters, webtoonSectionRatios } = createVerticalNovelFixture();
  const ctx = await mountFooter({
    pages,
    chapters,
    direction: 'vertical',
    currentIndex: 2,
    webtoonScrollRatio: 0.2,
    webtoonSectionRatios
  });
  try {
    const ticks = [...document.querySelectorAll('.md-reader-footer-tick')];
    assert.equal(ticks.length, 11);
    // 第 8 章 (index 7) 对应 webtoonSectionRatios[7] = 0.64 -> 64%，而不是均分 7/11=63.6%
    assert.equal(ticks[6].style.top, '64%');
    assert.equal(ctx.footer.style.getPropertyValue('--reader-footer-progress'), '20%');
  } finally {
    ctx.cleanup();
  }
});

test('竖向长卷小说鼠标左键拖动松手后落在章节中间连续位置，不会吸回章节刻度', async () => {
  const { pages, chapters, webtoonSectionRatios } = createVerticalNovelFixture();
  const ctx = await mountFooter({
    pages,
    chapters,
    direction: 'vertical',
    currentIndex: 2,
    webtoonScrollRatio: 0.2,
    webtoonSectionRatios
  });
  try {
    // 竖向 rect: top=100, height=1000 => 64% 在 clientY=740, 70% 在 clientY=800
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 376, clientY: 740, buttons: 1 });
    await nextTick();
    // 拖到第 8 章 (64%) 与第 9 章 (78%) 中间的 70% (clientY=800)
    dispatchPointer(window, 'pointermove', { clientX: 376, clientY: 800, buttons: 1 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-dragging'), true);
    assert.equal(ctx.footer.style.getPropertyValue('--reader-footer-progress'), '70%');

    dispatchPointer(window, 'pointerup', { clientX: 376, clientY: 800, buttons: 0 });
    await nextTick();
    assert.deepEqual(ctx.jumps, []);
    assert.deepEqual(ctx.ratioJumps, [0.7]);
    assert.equal(ctx.reader.currentIndex, 7);
    assert.equal(ctx.footer.style.getPropertyValue('--reader-footer-progress'), '70%');
  } finally {
    ctx.cleanup();
  }
});

test('竖向长卷小说鼠标单击章节刻度时直接跳转到对应章节起始页', async () => {
  const { pages, chapters, webtoonSectionRatios } = createVerticalNovelFixture();
  const ctx = await mountFooter({
    pages,
    chapters,
    direction: 'vertical',
    currentIndex: 7,
    webtoonScrollRatio: 0.7,
    webtoonSectionRatios
  });
  try {
    // 第 8 章 (index 7) 在 64% -> clientY=740
    dispatchPointer(ctx.range, 'pointerdown', { clientX: 376, clientY: 743, buttons: 1 });
    dispatchPointer(window, 'pointerup', { clientX: 376, clientY: 743, buttons: 0 });
    await nextTick();
    assert.deepEqual(ctx.jumps, [7]);
    assert.deepEqual(ctx.ratioJumps, []);
    assert.equal(ctx.footer.style.getPropertyValue('--reader-footer-progress'), '64%');
  } finally {
    ctx.cleanup();
  }
});

test('单章节长卷的竖向滑条支持键盘定位及首尾跳转', async () => {
  const ctx = await mountFooter({
    pages: createPages(1),
    direction: 'vertical',
    webtoonScrollRatio: 0.5,
    webtoonSectionRatios: [0]
  });
  try {
    assert.equal(ctx.range.disabled, false);
    assert.equal(ctx.range.max, '100');
    assert.equal(ctx.range.value, '50');
    for (const key of ['ArrowDown', 'Home', 'End']) {
      ctx.range.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
    await nextTick();
    assert.deepEqual(ctx.ratioJumps, [0.55, 0, 1]);
    assert.equal(ctx.range.value, '100');
  } finally {
    ctx.cleanup();
  }
});

test('安卓竖向长卷小说长按磁吸章节刻度震动，继续往下拖取消吸附并落在连续位置', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { pages, chapters, webtoonSectionRatios } = createVerticalNovelFixture();
  const ctx = await mountFooter({
    pages,
    chapters,
    direction: 'vertical',
    android: true,
    currentIndex: 2,
    webtoonScrollRatio: 0.2,
    webtoonSectionRatios
  });
  try {
    dispatchPointer(ctx.range, 'pointerdown', { pointerType: 'touch', pointerId: 41, clientX: 376, clientY: 600 });
    t.mock.timers.tick(350);
    await nextTick();
    ctx.vibrations.length = 0;

    // 拖入第 8 章 (64% -> 740px) ±8px 吸附半径 (745px)
    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 41, clientX: 376, clientY: 745 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-snapped'), true);
    assert.equal(ctx.footer.style.getPropertyValue('--reader-footer-progress'), '64%');
    assert.deepEqual(ctx.vibrations, [18]);

    // 继续往下拖出 ±14px 释放半径到 70% (clientY=800)
    dispatchPointer(window, 'pointermove', { pointerType: 'touch', pointerId: 41, clientX: 376, clientY: 800 });
    await nextTick();
    assert.equal(ctx.track.classList.contains('is-snapped'), false);
    assert.equal(ctx.footer.style.getPropertyValue('--reader-footer-progress'), '70%');

    dispatchPointer(window, 'pointerup', { pointerType: 'touch', pointerId: 41, clientX: 376, clientY: 800 });
    await nextTick();
    assert.deepEqual(ctx.jumps, []);
    assert.deepEqual(ctx.ratioJumps, [0.7]);
    assert.equal(ctx.footer.style.getPropertyValue('--reader-footer-progress'), '70%');
  } finally {
    ctx.cleanup();
  }
});
