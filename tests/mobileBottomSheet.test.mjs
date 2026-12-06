import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';
import { transform } from 'esbuild';

const { window } = new JSDOM('<button id="trigger">打开</button><div id="app"></div>');
Object.assign(globalThis, {
  window, document: window.document, Element: window.Element, HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement, Node: window.Node, getComputedStyle: window.getComputedStyle.bind(window)
});
window.innerWidth = 390;
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
window.HTMLDialogElement.prototype.close = function () { this.open = false; };
Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { get: () => 660 });
Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', {
  configurable: true,
  get: () => (window.innerWidth < 900 ? 390 : 372)
});
window.HTMLElement.prototype.getBoundingClientRect = function () {
  return { top: 184, bottom: 844, left: 0, right: 390, width: 390, height: 660 };
};
const viewport = Object.assign(new window.EventTarget(), { height: 844, offsetTop: 0 });
Object.defineProperty(window, 'visualViewport', { value: viewport });
const frames = new Map();
let sequence = 0;
let now = 0;
Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
globalThis.requestAnimationFrame = cb => { frames.set(++sequence, cb); return sequence; };
globalThis.cancelAnimationFrame = id => frames.delete(id);
const { createApp, h, nextTick, reactive } = await import('vue');
const require = createRequire(import.meta.url);
const source = await readFile(new URL('../src/components/MobileBottomSheet.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
let compiled = compileScript(descriptor, { id: 'mobile-sheet-test', inlineTemplate: true }).content;
compiled = compiled.replace(/from ["']vue["']/g, `from '${pathToFileURL(require.resolve('vue')).href}'`);
compiled = compiled.replace("import ReaderDrawerHeader from './ReaderDrawerHeader.vue';", `const ReaderDrawerHeader = {
  emits: ['close'], setup(_, { emit }) { return () => h('header', { class: 'md-drawer-header' }, [h('button', { onClick: () => emit('close') }, '关闭')]); }
};`);
compiled = compiled.replace("import DesktopScrollbar from './DesktopScrollbar.vue';", `const DesktopScrollbar = {
  props: ['target', 'insetTop', 'insetBottom', 'disabled'],
  setup(props) {
    return () => {
      globalThis.__lastMobileSheetScrollbar = {
        target: props.target,
        insetTop: props.insetTop,
        insetBottom: props.insetBottom,
        disabled: props.disabled
      };
      return h('div', { class: 'desktop-scrollbar-stub', 'data-disabled': String(!!props.disabled) });
    };
  }
};`);
compiled = "import { h } from '" + pathToFileURL(require.resolve('vue')).href + "';\n" + compiled;
for (const file of ['composables/useViewport.ts', 'composables/useSheetDrag.ts', 'composables/useSheetSpring.ts', 'composables/usePanelResizeTransition.ts', 'services/settingsSelectScrollLock.ts', 'services/sheetDialogs.ts']) {
  compiled = compiled.replaceAll(`'../${file}'`, `'${new URL(`../src/${file}`, import.meta.url).href}'`);
}
compiled = compiled.replaceAll("'../composables/useI18n.ts'", `'${new URL('../src/composables/useI18n.ts', import.meta.url).href}'`);
const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
const { default: MobileBottomSheet } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

async function flush() { for (let i = 0; i < 5; i++) await nextTick(); }
async function advance(ms = 2000) {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000 / 120) {
    now += 1000 / 120;
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach(cb => cb(now));
  }
  await flush();
}
function wheel() {
  const event = new window.WheelEvent('wheel', { bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event.defaultPrevented;
}
function mount(extra = {}) {
  viewport.height = 844;
  viewport.offsetTop = 0;
  document.querySelector('#trigger').focus();
  const state = reactive({ open: true, busy: false, backdropDismissible: true, ...extra });
  const events = [];
  const app = createApp({ render: () => h(MobileBottomSheet, {
    ...state, title: '测试面板', titleId: 'test-sheet-title',
    onClose: () => events.push('close'), onCancel: () => events.push('cancel'), onClosed: () => events.push('closed')
  }, { default: () => h('input', { 'aria-label': '名称' }), footer: () => h('button', '确认') }) });
  app.mount('#app');
  return { app, state, events };
}

test('初始打开进入原生模态层，收场完成前保持背景锁，关闭后恢复焦点', async () => {
  const { app, state, events } = mount();
  try {
    await flush();
    await advance();
    assert.equal(document.querySelector('dialog').open, true);
    assert.equal(wheel(), true);
    state.open = false;
    await flush();
    await advance(60);
    assert.equal(document.querySelector('dialog').open, true);
    assert.equal(wheel(), true);
    await advance();
    assert.equal(document.querySelector('dialog').open, false);
    assert.equal(wheel(), false);
    assert.equal(document.activeElement.id, 'trigger');
    assert.deepEqual(events, ['closed']);
  } finally { app.unmount(); }
});

test('离场中重开不会释放模态层与滚动锁，卸载会清理动画及监听', async () => {
  const { app, state } = mount();
  await flush();
  await advance();
  state.open = false;
  await flush();
  await advance(60);
  state.open = true;
  await flush();
  await advance();
  assert.equal(document.querySelector('dialog').open, true);
  assert.equal(wheel(), true);
  app.unmount();
  assert.equal(wheel(), false);
  assert.equal(frames.size, 0);
  assert.equal(document.documentElement.style.overflowY, '');
});

test('忙碌时所有关闭入口都受保护，下载时可单独禁止遮罩关闭', async () => {
  const { app, state, events } = mount({ busy: true });
  try {
    await flush();
    const dialog = document.querySelector('dialog');
    document.querySelector('.md-drawer-header button').click();
    dialog.click();
    const cancel = new window.Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancel);
    assert.equal(cancel.defaultPrevented, true);
    assert.deepEqual(events, []);
    state.busy = false;
    state.backdropDismissible = false;
    await flush();
    dialog.click();
    assert.deepEqual(events, []);
    dialog.dispatchEvent(new window.Event('cancel', { cancelable: true }));
    document.querySelector('.md-drawer-header button').click();
    assert.deepEqual(events, ['cancel', 'close']);
  } finally { app.unmount(); }
});

test('忙碌态下点遮罩仅在 scrimCloseable 时发出收起，不触发关闭按钮/拖拽通道', async () => {
  const { app, state, events } = mount({ busy: true, scrimCloseable: true });
  try {
    await flush();
    const dialog = document.querySelector('dialog');
    dialog.click();
    assert.deepEqual(events, ['close']);
  } finally { app.unmount(); }
});

test('忙碌态且未开启 scrimCloseable 时点遮罩不关闭', async () => {
  const { app, events } = mount({ busy: true });
  try {
    await flush();
    document.querySelector('dialog').click();
    assert.deepEqual(events, []);
  } finally { app.unmount(); }
});

test('指针从面板内拖到遮罩上松手时不会误关闭', async () => {
  const { app, events } = mount();
  try {
    await flush();
    const dialog = document.querySelector('dialog');
    dialog.querySelector('.md-mobile-sheet').dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
    dialog.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
    assert.deepEqual(events, []);
    dialog.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
    dialog.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
    assert.deepEqual(events, ['close']);
  } finally { app.unmount(); }
});

test('软键盘改变可视视口时调整面板可用高度，关闭后移除监听', async () => {
  const { app, state } = mount();
  try {
    await flush();
    const dialog = document.querySelector('dialog');
    viewport.height = 420;
    viewport.offsetTop = 20;
    viewport.dispatchEvent(new window.Event('resize'));
    assert.equal(dialog.style.height, '420px');
    assert.equal(dialog.style.top, '20px');
    assert.equal(dialog.style.getPropertyValue('--md-sheet-viewport-height'), '420px');
    state.open = false;
    await flush();
    await advance();
    viewport.height = 700;
    viewport.dispatchEvent(new window.Event('resize'));
    assert.equal(dialog.style.height, '420px');
  } finally { app.unmount(); }
});

test('旧 Android WebView 使用原生键盘提供的可见高度，并在键盘收起时复原', async () => {
  const { app } = mount();
  const rootStyle = document.documentElement.style;
  const property = '--homura-android-ime-viewport-height';
  const update = () => window.dispatchEvent(new window.Event('homura-android-ime-viewport'));
  try {
    await flush();
    const dialog = document.querySelector('dialog');
    assert.equal(dialog.classList.contains('is-keyboard-open'), false);
    rootStyle.setProperty(property, '520px');
    update();
    await flush();
    assert.equal(dialog.style.height, '520px');
    assert.equal(dialog.classList.contains('is-keyboard-open'), true);
    viewport.height = 500;
    viewport.dispatchEvent(new window.Event('resize'));
    assert.equal(dialog.style.height, '500px');
    viewport.height = 844;
    rootStyle.removeProperty(property);
    update();
    await flush();
    assert.equal(dialog.style.height, '844px');
    assert.equal(dialog.classList.contains('is-keyboard-open'), false);
  } finally {
    rootStyle.removeProperty(property);
    app.unmount();
  }
});

test('键盘锚定模式保持打开时的面板位置，不随软键盘上移', async () => {
  const { app, state } = mount({ keyboardAnchored: true });
  try {
    await flush();
    const dialog = document.querySelector('dialog');
    assert.equal(dialog.classList.contains('is-keyboard-anchored'), true);
    assert.equal(dialog.style.height, '844px');
    assert.equal(dialog.style.top, '0px');
    assert.equal(dialog.style.getPropertyValue('--md-sheet-anchored-layout-height'), '844px');
    assert.equal(dialog.style.getPropertyValue('--md-sheet-anchored-height'), '658px');
    viewport.height = 420;
    viewport.offsetTop = 20;
    viewport.dispatchEvent(new window.Event('resize'));
    assert.equal(dialog.style.height, '844px');
    assert.equal(dialog.style.top, '0px');
    assert.equal(dialog.style.getPropertyValue('--md-sheet-anchored-height'), '658px');
    assert.equal(dialog.style.getPropertyValue('--md-sheet-keyboard-overlap'), '404px');
    state.open = false;
    await flush();
    await advance();
    assert.equal(document.querySelector('dialog').open, false);
  } finally { app.unmount(); }
});

test('同一轮快速打开再关闭不会留下滚动锁或原生模态层', async () => {
  const { app, state } = mount({ open: false });
  try {
    state.open = true;
    await nextTick();
    state.open = false;
    await flush();
    await advance();
    assert.equal(document.querySelector('dialog').open, false);
    assert.equal(wheel(), false);
  } finally { app.unmount(); }
});

test('减少动态效果时直接落位，关闭同步释放模态层', async () => {
  const original = window.matchMedia;
  window.matchMedia = () => ({ matches: true });
  const { app, state } = mount();
  try {
    await flush();
    assert.equal(document.querySelector('dialog').open, true);
    assert.equal(frames.size, 0);
    state.open = false;
    await flush();
    assert.equal(document.querySelector('dialog').open, false);
    assert.equal(wheel(), false);
  } finally {
    app.unmount();
    window.matchMedia = original;
  }
});

test('桌面侧栏入场使用临界阻尼，不在静止位右侧回弹', async () => {
  window.innerWidth = 1280;
  const { app, state } = mount({ desktopSide: true });
  try {
    await flush();
    const sheet = document.querySelector('.md-mobile-sheet');
    const positions = [];
    for (let elapsed = 0; elapsed < 700; elapsed += 1000 / 120) {
      now += 1000 / 120;
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach(cb => cb(now));
      await flush();
      const transform = sheet.style.transform;
      if (transform.startsWith('translate3d(')) {
        positions.push(Number.parseFloat(transform.slice('translate3d('.length)));
      }
    }
    assert.ok(positions.some(position => position > 0));
    assert.ok(positions.every(position => position >= 0), `桌面入场出现横向过冲：${positions.filter(position => position < 0)}`);
    state.open = false;
    await flush();
    await advance();
    assert.equal(document.querySelector('dialog').open, false);
  } finally {
    app.unmount();
    window.innerWidth = 390;
  }
});

test('桌面侧栏落位后聚焦面板，收起后将焦点还给触发按钮', async () => {
  window.innerWidth = 1280;
  const { app, state } = mount({ desktopSide: true });
  try {
    await flush();
    const sheet = document.querySelector('.md-mobile-sheet');
    assert.ok(!sheet.contains(document.activeElement), '入场途中不聚焦屏外面板');
    await advance();
    assert.equal(document.activeElement, sheet, '落位后聚焦面板，关闭按钮等待键盘导航');
    state.open = false;
    await flush();
    await advance();
    assert.equal(document.activeElement.id, 'trigger');
  } finally {
    app.unmount();
    window.innerWidth = 390;
  }
});

test('入场时用户已经聚焦输入框，落位后不抢回焦点', async () => {
  const { app } = mount();
  try {
    await flush();
    const input = document.querySelector('.md-mobile-sheet input');
    input.focus();
    await advance();
    assert.equal(document.activeElement, input);
  } finally { app.unmount(); }
});

test('原生 Esc 提前关闭模态层时重新撑住，离场结束后再释放滚动锁', async () => {
  const { app, state, events } = mount();
  try {
    await flush();
    await advance();
    const dialog = document.querySelector('dialog');
    dialog.close();
    dialog.dispatchEvent(new window.Event('close'));
    await flush();
    assert.equal(dialog.open, true);
    assert.equal(wheel(), true);
    state.open = false;
    await flush();
    await advance();
    assert.equal(dialog.open, false);
    assert.equal(wheel(), false);
    assert.deepEqual(events, ['closed']);
  } finally { app.unmount(); }
});

test('桌面阅读侧栏拖出关闭后，遮罩离场期间保持透明不闪回', async () => {
  window.innerWidth = 1280;
  const { app, state, events } = mount({ reader: true });
  try {
    await flush();
    await advance();
    const sheet = document.querySelector('.md-reader-sheet');
    const scrim = document.querySelector('.md-scrim');
    const firePointer = (type, x, y) => {
      const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      Object.defineProperty(event, 'pointerType', { value: 'mouse' });
      sheet.dispatchEvent(event);
    };
    firePointer('pointerdown', 1000, 120);
    firePointer('pointermove', 1200, 122);
    await advance(20);
    firePointer('pointerup', 1200, 122);
    await advance(600);
    assert.deepEqual(events, ['close']);
    assert.equal(scrim.style.opacity, '0');
    state.open = false;
    await flush();
    // 面板同步退场结束后，仍在离场中的遮罩不应恢复为默认不透明
    assert.equal(scrim.style.opacity, '0');
    assert.equal(scrim.style.transition, 'none');
    await advance(60);
    assert.equal(document.querySelector('.md-scrim'), null);
  } finally {
    app.unmount();
    window.innerWidth = 390;
  }
});

test('桌面侧栏模式下挂载 DesktopScrollbar，紧凑模式不挂载且支持自定义滚动目标', async () => {
  globalThis.__lastMobileSheetScrollbar = null;
  const compactMount = mount({ desktopSide: true });
  try {
    await flush();
    await advance();
    assert.equal(document.querySelector('.desktop-scrollbar-stub'), null);
  } finally {
    compactMount.app.unmount();
  }

  window.innerWidth = 1440;
  const sideMount = mount({ desktopSide: true });
  try {
    await flush();
    await advance();
    const stub = document.querySelector('.desktop-scrollbar-stub');
    assert.ok(stub);
    assert.equal(globalThis.__lastMobileSheetScrollbar?.target, document.querySelector('.md-mobile-sheet-body'));
    assert.equal(globalThis.__lastMobileSheetScrollbar?.disabled, false);

    const customTarget = document.createElement('div');
    sideMount.state.scrollTarget = customTarget;
    await flush();
    assert.equal(globalThis.__lastMobileSheetScrollbar?.target, customTarget);
  } finally {
    sideMount.app.unmount();
    window.innerWidth = 390;
    globalThis.__lastMobileSheetScrollbar = null;
  }
});
