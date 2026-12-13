import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>');
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  SVGElement: dom.window.SVGElement,
  Node: dom.window.Node,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  requestAnimationFrame: callback => setTimeout(callback, 0),
  cancelAnimationFrame: id => clearTimeout(id)
});
window.matchMedia = () => ({ matches: true });

const { createApp, defineComponent, h, nextTick, ref } = await import('vue');
const { useSheetDrag } = await import('../src/composables/useSheetDrag.ts');

async function mount({ compact = true } = {}) {
  let closed = 0;
  let actionClicks = 0;
  const progressLog = [];
  const isCompact = ref(compact);
  const isOpen = ref(true);
  const canDrag = ref(true);
  const Host = defineComponent({
    setup() {
      const { sheetRef } = useSheetDrag({
        isCompact,
        canDrag,
        isOpen,
        onClose: () => { closed += 1; },
        onDragProgress: value => { progressLog.push(value); }
      });
      return () => h('div', { id: 'sheet', ref: sheetRef }, [
        h('button', { id: 'action', type: 'button', onClick: () => { actionClicks += 1; } }, '按钮'),
        h('input', { id: 'field', type: 'range' }),
        h('div', { id: 'nodrag', 'data-sheet-no-drag': '' }, '禁拖'),
        h('div', { id: 'scroll', style: 'overflow-y: auto;' }, [h('p', { id: 'scrolled' }, '内容')]),
        h('div', { id: 'plain' }, '留白')
      ]);
    }
  });
  const app = createApp(Host);
  app.mount('#app');
  await nextTick();
  await nextTick();
  const sheet = document.querySelector('#sheet');
  const scroller = document.querySelector('#scroll');
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => 400, configurable: true },
    clientHeight: { get: () => 200, configurable: true }
  });
  scroller.scrollTop = 0;
  Object.defineProperty(sheet, 'offsetHeight', {
    get: () => parseFloat(sheet.style.height) || 500,
    configurable: true
  });
  Object.defineProperty(sheet, 'offsetWidth', {
    get: () => 372,
    configurable: true
  });
  return {
    sheet,
    scroller,
    canDrag,
    progressLog,
    get actionClicks() { return actionClicks; },
    get closed() { return closed; },
    cleanup() { app.unmount(); }
  };
}

function firePointer(target, type, x, y, { pointerId = 1, button = 0, pointerType = 'mouse' } = {}) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  target.dispatchEvent(event);
}

function fireTouch(target, type, x, y) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  const touches = type === 'touchend' || type === 'touchcancel'
    ? []
    : [{ identifier: 1, clientX: x, clientY: y }];
  Object.defineProperty(event, 'touches', { value: touches });
  target.dispatchEvent(event);
}

const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

test('从整张卡片留白处下拉会跟手移动，超过阈值松手关闭', async () => {
  const context = await mount();
  try {
    const plain = document.querySelector('#plain');
    fireTouch(plain, 'touchstart', 100, 100);
    fireTouch(plain, 'touchmove', 100, 120);
    await nextFrame();
    assert.match(context.sheet.style.transform, /translate3d\(0, 20px, 0\)/);
    fireTouch(plain, 'touchmove', 100, 240);
    fireTouch(plain, 'touchend', 100, 240);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(context.closed, 1);
  } finally { context.cleanup(); }
});

test('按钮和输入控件保留原生点击，不触发整卡拖动', async () => {
  const context = await mount();
  try {
    const action = document.querySelector('#action');
    fireTouch(action, 'touchstart', 100, 100);
    fireTouch(action, 'touchmove', 100, 220);
    assert.equal(context.sheet.style.transform, '');
    assert.equal(context.closed, 0);
  } finally { context.cleanup(); }
});

test('滚动区域未回到顶部时下拉交给原生滚动，回顶后才接管', async () => {
  const context = await mount();
  try {
    const target = document.querySelector('#scrolled');
    context.scroller.scrollTop = 60;
    fireTouch(target, 'touchstart', 100, 100);
    fireTouch(target, 'touchmove', 100, 180);
    assert.equal(context.sheet.style.transform, '');
    fireTouch(target, 'touchstart', 100, 200);
    fireTouch(target, 'touchmove', 100, 100);
    assert.equal(context.sheet.style.height, '');

    context.scroller.scrollTop = 0;
    fireTouch(target, 'touchstart', 100, 100);
    fireTouch(target, 'touchmove', 100, 180);
    await nextFrame();
    assert.match(context.sheet.style.transform, /translate3d\(0, 80px, 0\)/);
  } finally { context.cleanup(); }
});

test('向上拖动整张卡片抬升到最大档位，横向手势仍不接管', async () => {
  const context = await mount();
  try {
    const plain = document.querySelector('#plain');
    fireTouch(plain, 'touchstart', 100, 400);
    fireTouch(plain, 'touchmove', 100, 100);
    await nextFrame();
    assert.equal(context.sheet.style.height, '768px');
    fireTouch(plain, 'touchend', 100, 100);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(context.sheet.style.height, '768px');
    assert.equal(context.sheet.style.transform, '');
    assert.equal(context.closed, 0);

    fireTouch(plain, 'touchstart', 100, 300);
    fireTouch(plain, 'touchmove', 220, 300);
    assert.equal(context.sheet.style.height, '768px');
    assert.equal(context.closed, 0);
  } finally { context.cleanup(); }
});

test('双档位：小幅下拉回弹到扩展档，过半下拉回到默认档', async () => {
  const context = await mount();
  try {
    const plain = document.querySelector('#plain');
    fireTouch(plain, 'touchstart', 100, 400);
    fireTouch(plain, 'touchmove', 100, 100);
    fireTouch(plain, 'touchend', 100, 100);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(context.sheet.style.height, '768px');

    fireTouch(plain, 'touchstart', 100, 200);
    fireTouch(plain, 'touchmove', 100, 280);
    fireTouch(plain, 'touchend', 100, 280);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(context.sheet.style.height, '768px');

    fireTouch(plain, 'touchstart', 100, 200);
    fireTouch(plain, 'touchmove', 100, 400);
    fireTouch(plain, 'touchend', 100, 400);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(context.sheet.style.height, '');
    assert.equal(context.closed, 0);
  } finally { context.cleanup(); }
});

test('扩展档位一路下拉：先收回默认档，再继续下拉关闭', async () => {
  const context = await mount();
  try {
    const plain = document.querySelector('#plain');
    fireTouch(plain, 'touchstart', 100, 400);
    fireTouch(plain, 'touchmove', 100, 100);
    fireTouch(plain, 'touchend', 100, 100);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(context.sheet.style.height, '768px');

    fireTouch(plain, 'touchstart', 100, 100);
    fireTouch(plain, 'touchmove', 100, 500);
    fireTouch(plain, 'touchend', 100, 500);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(context.closed, 1);
  } finally { context.cleanup(); }
});

test('最大档位下向上拖动交还给内容滚动', async () => {
  const context = await mount();
  try {
    const plain = document.querySelector('#plain');
    fireTouch(plain, 'touchstart', 100, 400);
    fireTouch(plain, 'touchmove', 100, 100);
    fireTouch(plain, 'touchend', 100, 100);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(context.sheet.style.height, '768px');

    const target = document.querySelector('#scrolled');
    context.scroller.scrollTop = 0;
    fireTouch(target, 'touchstart', 100, 300);
    fireTouch(target, 'touchmove', 100, 180);
    assert.equal(context.sheet.style.height, '768px');
    assert.equal(context.sheet.style.transform, '');
  } finally { context.cleanup(); }
});

test('忙碌态中断尚未释放的拖动，恢复面板位置并阻止关闭', async () => {
  const context = await mount();
  try {
    const plain = document.querySelector('#plain');
    fireTouch(plain, 'touchstart', 100, 100);
    fireTouch(plain, 'touchmove', 100, 130);
    await nextFrame();
    assert.match(context.sheet.style.transform, /30px/);
    fireTouch(plain, 'touchmove', 100, 400);
    context.canDrag.value = false;
    await nextTick();
    await nextFrame();
    fireTouch(plain, 'touchend', 100, 400);
    assert.equal(context.sheet.style.transform, '');
    assert.equal(context.closed, 0);
  } finally { context.cleanup(); }
});

test('桌面侧边栏：鼠标从列表按钮或留白处向右拖动跟手右移，超阈值松手关闭并吞掉误点', async () => {
  const context = await mount({ compact: false });
  try {
    const action = document.querySelector('#action');
    firePointer(action, 'pointerdown', 100, 120);
    firePointer(action, 'pointermove', 160, 122);
    await nextFrame();
    assert.match(context.sheet.style.transform, /translate3d\(60px, 0, 0\)/);
    assert.ok(context.progressLog.some(value => typeof value === 'number' && value > 0.1 && value < 0.3));
    firePointer(action, 'pointermove', 260, 124);
    firePointer(action, 'pointerup', 260, 124);
    action.click();
    assert.equal(context.actionClicks, 0);
    assert.equal(context.closed, 1);
    assert.equal(context.sheet.style.transform, 'translate3d(100%, 0, 0)');
  } finally { context.cleanup(); }
});

test('桌面侧边栏：小幅右拖松手回弹不关闭，且向左或纵向拖动不接管', async () => {
  const context = await mount({ compact: false });
  try {
    const plain = document.querySelector('#plain');
    firePointer(plain, 'pointerdown', 150, 120);
    firePointer(plain, 'pointermove', 110, 120);
    await nextFrame();
    assert.equal(context.sheet.style.transform, '');
    firePointer(plain, 'pointerup', 110, 120);

    firePointer(plain, 'pointerdown', 150, 120);
    firePointer(plain, 'pointermove', 152, 200);
    await nextFrame();
    assert.equal(context.sheet.style.transform, '');
    firePointer(plain, 'pointerup', 152, 200);

    firePointer(plain, 'pointerdown', 100, 120);
    firePointer(plain, 'pointermove', 150, 122);
    await nextFrame();
    assert.match(context.sheet.style.transform, /translate3d\(50px, 0, 0\)/);
    await new Promise(resolve => setTimeout(resolve, 110));
    firePointer(plain, 'pointerup', 150, 122);
    assert.equal(context.closed, 0);
    assert.equal(context.sheet.style.transform, '');
    assert.equal(context.progressLog.at(-1), null);
  } finally { context.cleanup(); }
});

test('桌面侧边栏：滑条/输入框和显式禁拖区保留自身交互，不触发侧滑关闭', async () => {
  const context = await mount({ compact: false });
  try {
    const field = document.querySelector('#field');
    const nodrag = document.querySelector('#nodrag');
    firePointer(field, 'pointerdown', 100, 120);
    firePointer(field, 'pointermove', 260, 120);
    await nextFrame();
    assert.equal(context.sheet.style.transform, '');
    firePointer(field, 'pointerup', 260, 120);

    firePointer(nodrag, 'pointerdown', 100, 120);
    firePointer(nodrag, 'pointermove', 260, 120);
    await nextFrame();
    assert.equal(context.sheet.style.transform, '');
    firePointer(nodrag, 'pointerup', 260, 120);
    assert.equal(context.closed, 0);
  } finally { context.cleanup(); }
});

test('短内容未溢出时不触发上拉大档位，但仍可正常下拉关闭', async () => {
  const context = await mount();
  try {
    Object.defineProperties(context.scroller, {
      scrollHeight: { get: () => 200, configurable: true },
      clientHeight: { get: () => 200, configurable: true }
    });
    const plain = document.querySelector('#plain');
    fireTouch(plain, 'touchstart', 100, 400);
    fireTouch(plain, 'touchmove', 100, 100);
    fireTouch(plain, 'touchend', 100, 100);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(context.sheet.style.height, '');
    assert.equal(context.sheet.classList.contains('is-sheet-expanded'), false);
    assert.equal(context.closed, 0);

    fireTouch(plain, 'touchstart', 100, 100);
    fireTouch(plain, 'touchmove', 100, 260);
    fireTouch(plain, 'touchend', 100, 260);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(context.closed, 1);
  } finally { context.cleanup(); }
});

test('紧凑端纵向拖拽全程不写入 willChange，仅高度变化时不触发 transform 过渡', async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = () => ({ matches: false });
  const context = await mount();
  try {
    const plain = document.querySelector('#plain');
    // 上拉展开但未到最大高度，验证落位仅过渡 height，且不写 willChange / 内联 transform
    fireTouch(plain, 'touchstart', 100, 400);
    fireTouch(plain, 'touchmove', 100, 200);
    await nextFrame();
    assert.equal(context.sheet.style.willChange, '');
    assert.equal(context.sheet.style.transform, '');
    fireTouch(plain, 'touchend', 100, 200);
    assert.match(context.sheet.style.transition, /^height \d+ms /);
    assert.doesNotMatch(context.sheet.style.transition, /transform/);
    assert.equal(context.sheet.style.willChange, '');
    await new Promise(resolve => setTimeout(resolve, 260));
    assert.equal(context.sheet.style.height, '768px');
    assert.equal(context.sheet.style.transition, '');
    assert.equal(context.sheet.style.transform, '');
    assert.equal(context.sheet.style.willChange, '');

    // 下拉后取消（settleBack）同样不写入 willChange，并在落位后清空内联 transform 与 transition
    fireTouch(plain, 'touchstart', 100, 200);
    fireTouch(plain, 'touchmove', 100, 500);
    await nextFrame();
    assert.equal(context.sheet.style.willChange, '');
    assert.match(context.sheet.style.transform, /translate3d\(0, \d+px, 0\)/);
    fireTouch(plain, 'touchcancel', 100, 500);
    assert.match(context.sheet.style.transition, /transform \d+ms /);
    assert.equal(context.sheet.style.willChange, '');
    await new Promise(resolve => setTimeout(resolve, 260));
    assert.equal(context.sheet.style.transition, '');
    assert.equal(context.sheet.style.transform, '');
    assert.equal(context.sheet.style.willChange, '');
    assert.equal(context.closed, 0);
  } finally {
    window.matchMedia = originalMatchMedia;
    context.cleanup();
  }
});
