import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const { window } = new JSDOM('<meta id="homuraThemeColor"><div id="app"></div>', { url: 'http://localhost/' });
Object.assign(globalThis, {
  window, document: window.document, localStorage: window.localStorage,
  Element: window.Element, SVGElement: window.SVGElement,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: () => 1, cancelAnimationFrame() {}
});
let reduced = false;
window.matchMedia = query => ({ matches: query.includes('prefers-reduced-motion') && reduced, addEventListener() {}, removeEventListener() {} });
let timerId = 0;
const timers = new Map();
window.setTimeout = callback => { timers.set(++timerId, callback); return timerId; };
window.clearTimeout = id => timers.delete(id);
const { createApp, h, reactive, watch, nextTick } = await import('vue');
const { createPinia, disposePinia } = await import('pinia');
const { useThemeStore } = await import('../src/stores/theme.ts');
const { PREDICTIVE_BACK_PREVIEW_CAP } = await import('../src/composables/useSettingsTransition.ts');
const { createReaderBackExit, useReaderBackDismiss } = await import('../src/composables/useReaderBackDismiss.ts');

async function finishTimers() {
  const pending = [...timers.values()];
  timers.clear();
  for (const callback of pending) await callback();
  await nextTick();
}

async function fixture(run, { mode = 'light', paper = 'parchment', reduce = false } = {}) {
  reduced = reduce;
  localStorage.clear();
  timers.clear();
  const chrome = [];
  window.__TAURI__ = { window: { getCurrentWindow: () => ({
    setTheme: async value => chrome.push(['theme', value]),
    setBackgroundColor: async value => chrome.push(['canvas', value])
  }) } };
  document.documentElement.style.setProperty('--md-parchment-paper', '#F4E8D3');
  document.documentElement.style.setProperty('--md-reader-green-paper', '#E8F0E1');
  const pinia = createPinia();
  const theme = useThemeStore(pinia);
  theme.setSurfaceMode(mode, true);
  theme.setPureBlackMode(mode === 'dark');
  theme.setReaderSurfaceMode(paper);
  const reader = reactive({ currentBook: { id: 'book' }, closeReader() { this.currentBook = null; } });
  const ui = { readerDrawerOpen: false, settingsOpen: false, tocOpen: false, closeSettings() {}, closeToc() {} };
  let back;
  const app = createApp({
    setup() {
      back = useReaderBackDismiss(reader, ui);
      watch([() => !!reader.currentBook, back.readerDismissing], ([active, dismissing]) => {
        theme.setReaderActive(active && !dismissing);
      }, { immediate: true, flush: 'sync' });
      return () => h('div');
    }
  });
  app.use(pinia);
  app.mount('#app');
  try { await run({ reader, theme, chrome, back }); }
  finally { app.unmount(); disposePinia(pinia); timers.clear(); }
}

function pointer(x) {
  return { pointerId: 1, pointerType: 'touch', clientX: x, clientY: 100, currentTarget: null, preventDefault() {}, stopPropagation() {} };
}

test('确认退出即恢复标题栏，300 毫秒退场期间仍保留书籍以完成动画', async () => {
  for (const mode of ['light', 'dark']) {
    for (const paper of ['parchment', 'green']) {
      await fixture(async ({ reader, chrome, back }) => {
        back.dismissWithPredictiveBack();
        assert.equal(back.readerDismissing.value, true);
        assert.ok(reader.currentBook);
        assert.ok(document.documentElement.classList.contains('reader-back-settling'));
        assert.deepEqual(chrome.slice(-2), [['theme', mode], ['canvas', mode === 'dark' ? '#000000' : '#F8FAFC']]);
        const callsAtStart = chrome.length;
        await finishTimers();
        assert.equal(reader.currentBook, null);
        assert.equal(chrome.length, callsAtStart);
      }, { mode, paper });
    }
  }
});

test('拖动返回后取消不改变阅读标题栏，提交手势才恢复书架配色', () => fixture(async ({ reader, chrome, back }) => {
  const initialCalls = chrome.length;
  back.onPointerDown(pointer(0));
  back.onPointerMove(pointer(100));
  back.onPointerCancel(pointer(100));
  assert.equal(back.readerDismissing.value, false);
  assert.equal(chrome.length, initialCalls);
  await finishTimers();
  assert.ok(reader.currentBook);
  back.onPointerDown(pointer(0));
  back.onPointerMove(pointer(window.innerWidth));
  back.onPointerUp(pointer(window.innerWidth));
  assert.equal(back.readerDismissing.value, true);
  assert.deepEqual(chrome.at(-1), ['canvas', '#F8FAFC']);
  await finishTimers();
  assert.equal(reader.currentBook, null);
}));

test('退出期间换书会恢复阅读配色，过期退场回调不能关闭新书', () => fixture(async ({ reader, chrome, back }) => {
  back.dismissWithPredictiveBack();
  reader.currentBook = { id: 'new-book' };
  await nextTick();
  assert.equal(back.readerDismissing.value, false);
  assert.deepEqual(chrome.at(-1), ['canvas', '#F4E8D3']);
  await finishTimers();
  assert.equal(reader.currentBook.id, 'new-book');
}));

test('减少动效时退出立即关书并恢复原生标题栏', () => fixture(async ({ reader, chrome, back }) => {
  back.dismissWithPredictiveBack();
  assert.equal(reader.currentBook, null);
  assert.equal(back.readerDismissing.value, false);
  assert.deepEqual(chrome.at(-1), ['canvas', '#000000']);
  assert.equal(timers.size, 0);
}, { mode: 'dark', paper: 'green', reduce: true }));

test('加载失败页退场共用阅读器返回动画，300 毫秒后提交关闭并清理视觉状态', async () => {
  reduced = false;
  timers.clear();
  const exit = createReaderBackExit();
  let prepared = 0;
  let committed = 0;
  exit.start(() => { prepared++; }, () => { committed++; });
  assert.equal(prepared, 1);
  assert.equal(committed, 0);
  assert.equal(exit.dismissing.value, true);
  assert.ok(document.documentElement.classList.contains('reader-back-settling'));
  assert.equal(document.documentElement.style.getPropertyValue('--homura-back-reader-radius'), '26px');
  assert.equal(document.documentElement.style.getPropertyValue('--homura-back-scrim-opacity'), '0');
  // 退场期间重复触发被忽略
  exit.start(() => { prepared++; }, () => { committed++; });
  assert.equal(prepared, 1);
  await finishTimers();
  assert.equal(committed, 1);
  assert.equal(exit.dismissing.value, false);
  assert.equal(document.documentElement.classList.contains('reader-back-settling'), false);
  assert.equal(document.documentElement.style.getPropertyValue('--homura-back-reader-x'), '');

  // 中途取消立即复位且过期回调不再提交
  exit.start(() => { prepared++; }, () => { committed++; });
  exit.cancel();
  assert.equal(exit.dismissing.value, false);
  assert.equal(document.documentElement.classList.contains('reader-back-settling'), false);
  await finishTimers();
  assert.equal(committed, 1);

  // 减少动效时立即提交且不创建定时器
  reduced = true;
  exit.start(() => { prepared++; }, () => { committed++; });
  assert.equal(committed, 2);
  assert.equal(exit.dismissing.value, false);
  assert.equal(timers.size, 0);
  reduced = false;
});

async function morphBackFixture(run, { opening = false, canSettleOpening = true } = {}) {
  reduced = false;
  localStorage.clear();
  timers.clear();
  const prevCss = globalThis.CSS;
  const prevTimeline = Object.getOwnPropertyDescriptor(document, 'timeline');
  const prevClientWidth = Object.getOwnPropertyDescriptor(document.documentElement, 'clientWidth');
  const prevInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');

  Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { supports: () => true } });
  Object.defineProperty(document, 'timeline', { configurable: true, value: { currentTime: 1000 } });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 400 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

  const effects = [];
  function animate(keyframes, options) {
    const animation = new window.EventTarget();
    const completion = Promise.withResolvers();
    Object.assign(animation, {
      keyframes, options, currentTime: 0, playbackRate: 1, finished: completion.promise,
      pause: () => { animation.paused = true; },
      play: () => { animation.paused = false; },
      finish: () => completion.resolve(),
      cancel() {
        animation.dispatchEvent(new window.Event('cancel'));
        completion.reject(new Error('cancelled'));
      }
    });
    completion.promise.catch(() => {});
    effects.push(animation);
    return animation;
  }

  const clip = Object.assign(document.createElement('div'), { animate });
  const surface = Object.assign(document.createElement('div'), { animate });
  const content = Object.assign(document.createElement('div'), { animate });
  const anchor = document.createElement('div');
  anchor.style.borderTopLeftRadius = '16px';
  anchor.getBoundingClientRect = () => ({ left: 20, top: 100, right: 140, bottom: 260, width: 120, height: 160 });
  document.body.append(clip, anchor);

  const pinia = createPinia();
  const reader = reactive({ currentBook: { id: 'book' }, closeReader() { this.currentBook = null; } });
  const ui = { readerDrawerOpen: false, settingsOpen: false, tocOpen: false, closeSettings() {}, closeToc() {} };
  let isOpening = opening;
  let settleCalls = 0;
  let cancelCalls = 0;
  let back;

  const app = createApp({
    setup() {
      back = useReaderBackDismiss(
        reader,
        ui,
        () => isOpening,
        () => { cancelCalls++; isOpening = false; reader.closeReader(); },
        {
          getClipEl: () => clip,
          getSurfaceEl: () => surface,
          getContentEl: () => content,
          resolveAnchorEl: () => anchor,
          settleOpening: () => {
            settleCalls++;
            if (!canSettleOpening) return false;
            isOpening = false;
            return true;
          }
        }
      );
      return () => h('div');
    }
  });
  app.use(pinia);
  app.mount('#app');

  try {
    await run({
      reader,
      back,
      clip,
      effects,
      settleCalls: () => settleCalls,
      cancelCalls: () => cancelCalls,
      finishEffects: async () => {
        effects.forEach(animation => animation.finish());
        await new Promise(queueMicrotask);
        await nextTick();
      }
    });
  } finally {
    app.unmount();
    disposePinia(pinia);
    clip.remove();
    anchor.remove();
    if (prevCss === undefined) delete globalThis.CSS;
    else Object.defineProperty(globalThis, 'CSS', { configurable: true, value: prevCss });
    if (prevTimeline) Object.defineProperty(document, 'timeline', prevTimeline);
    else delete document.timeline;
    if (prevClientWidth) Object.defineProperty(document.documentElement, 'clientWidth', prevClientWidth);
    if (prevInnerHeight) Object.defineProperty(window, 'innerHeight', prevInnerHeight);
    timers.clear();
  }
}

test('开屏展开揭幕期间触发预见式返回时收敛揭幕并完整播放回缩形变', () => morphBackFixture(async ({
  reader, back, clip, effects, settleCalls, cancelCalls, finishEffects
}) => {
  back.onNativeBackEvent({ phase: 'started' });
  assert.equal(settleCalls(), 1);
  assert.equal(cancelCalls(), 0);
  assert.ok(clip.classList.contains('is-morphing'));
  assert.equal(effects.length, 4);

  back.onNativeBackEvent({ phase: 'progressed', progress: 1 });
  assert.equal(effects[0].currentTime, PREDICTIVE_BACK_PREVIEW_CAP * 1000);

  back.onNativeBackEvent({ phase: 'invoked' });
  assert.equal(back.readerDismissing.value, true);
  assert.ok(reader.currentBook);
  assert.ok(effects.every(animation => animation.playbackRate > 0));

  await finishEffects();
  assert.equal(reader.currentBook, null);
  assert.equal(back.readerDismissing.value, false);
}, { opening: true, canSettleOpening: true }));

test('仍在解析加载时触发返回仅取消开屏，不启动回缩形变', () => morphBackFixture(async ({
  reader, back, effects, settleCalls, cancelCalls
}) => {
  back.onNativeBackEvent({ phase: 'started' });
  assert.equal(settleCalls(), 1);
  assert.equal(effects.length, 0);

  back.onNativeBackEvent({ phase: 'invoked' });
  assert.equal(cancelCalls(), 1);
  assert.equal(effects.length, 0);
  assert.equal(reader.currentBook, null);
}, { opening: true, canSettleOpening: false }));

test('快速甩动导致系统 BackEvent.progress 直接跳到 1 时仍保留回缩形变收尾动画', () => morphBackFixture(async ({
  reader, back, effects, finishEffects
}) => {
  back.onNativeBackEvent({ phase: 'started' });
  back.onNativeBackEvent({ phase: 'progressed', progress: 1 });
  assert.equal(effects[0].currentTime, PREDICTIVE_BACK_PREVIEW_CAP * 1000);

  back.onNativeBackEvent({ phase: 'invoked' });
  assert.equal(back.readerDismissing.value, true);
  assert.ok(reader.currentBook, '不能跳过动画直接瞬间关书');
  assert.ok(effects.every(animation => animation.paused === false && animation.playbackRate > 0));

  await finishEffects();
  assert.equal(reader.currentBook, null);
  assert.equal(back.readerDismissing.value, false);
}, { opening: false }));

test('dismissToAnchor 播放标准书本关闭形变并执行自定义提交而不关闭阅读器保活状态', () => morphBackFixture(async ({
  reader, back, clip, effects, finishEffects
}) => {
  const prevRaf = globalThis.requestAnimationFrame;
  const rafQueue = [];
  globalThis.requestAnimationFrame = cb => { rafQueue.push(cb); return rafQueue.length; };
  const detailCover = document.createElement('div');
  detailCover.style.borderTopLeftRadius = '18px';
  detailCover.getBoundingClientRect = () => ({ left: 40, top: 80, right: 160, bottom: 250, width: 120, height: 170 });
  document.body.append(detailCover);

  try {
    let committed = 0;
    const started = back.dismissToAnchor(detailCover, () => { committed++; });
    assert.equal(started, true);
    assert.equal(back.readerDismissing.value, true);
    assert.ok(clip.classList.contains('is-morphing'));
    assert.equal(effects.length, 4);
    // 1 帧 rAF 预热前动画处于暂停待发状态
    assert.ok(effects.every(animation => animation.paused === true));
    assert.equal(rafQueue.length, 1);

    rafQueue.shift()(16);
    assert.ok(effects.every(animation => animation.paused === false && animation.playbackRate > 0));
    assert.equal(committed, 0);

    await finishEffects();
    assert.equal(committed, 1);
    assert.equal(back.readerDismissing.value, false);
    assert.ok(reader.currentBook, '只隐藏保活，不应清空 reader.currentBook');
  } finally {
    detailCover.remove();
    globalThis.requestAnimationFrame = prevRaf;
  }
}, { opening: false }));
