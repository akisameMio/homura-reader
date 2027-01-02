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
  Document: window.Document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  Node: window.Node,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: callback => setTimeout(callback, 0),
  cancelAnimationFrame: clearTimeout
});
window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });

const { createApp, h, nextTick, ref } = await import('vue');
const require = createRequire(import.meta.url);

async function compileMdTooltip() {
  const source = await readFile(new URL('../src/components/MdTooltip.vue', import.meta.url), 'utf8');
  const { descriptor } = parse(source);
  let compiled = compileScript(descriptor, { id: 'MdTooltip', inlineTemplate: true }).content;
  compiled = compiled.replace(/from ["']vue["']/g, `from '${pathToFileURL(require.resolve('vue')).href}'`);
  compiled = compiled.replace("import MdFadeText from './MdFadeText.vue';", MD_FADE_TEXT_STUB);
  compiled = compiled.replaceAll(
    "'../services/spring.ts'",
    `'${new URL('../src/services/spring.ts', import.meta.url).href}'`
  );
  const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
  return `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
}

const { default: MdTooltip } = await import(await compileMdTooltip());

function makePointerEvent(type, { pointerType = 'mouse', trusted = true } = {}) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  const implSymbol = Object.getOwnPropertySymbols(event).find(
    sym => event[sym] && typeof event[sym] === 'object' && 'isTrusted' in event[sym]
  );
  if (implSymbol) {
    Object.defineProperty(event[implSymbol], 'isTrusted', {
      get: () => trusted,
      set() {},
      configurable: true
    });
  }
  return event;
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function mockRect(el, rect) {
  el.getBoundingClientRect = () => ({
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    width: rect.width,
    height: rect.height,
    toJSON() {}
  });
}

test('鼠标悬停延迟显示，过滤非可信/非鼠标事件，点击/Esc/滚动立即关闭', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({
    render: () => h(MdTooltip, { label: '排序方式', delay: 25 }, {
      default: () => h('button', { type: 'button', id: 'btn-hover' }, '排序')
    })
  });
  app.mount(host);
  try {
    const anchor = host.querySelector('.md-tooltip-anchor');

    // 非可信或触控指针不触发
    anchor.dispatchEvent(makePointerEvent('pointerenter', { pointerType: 'mouse', trusted: false }));
    anchor.dispatchEvent(makePointerEvent('pointerenter', { pointerType: 'touch', trusted: true }));
    await wait(45);
    await nextTick();
    assert.equal(document.querySelector('.md-tooltip-bubble.is-visible'), null);

    // 可信鼠标悬停，延迟前不显示，延迟后显示
    anchor.dispatchEvent(makePointerEvent('pointerenter', { pointerType: 'mouse', trusted: true }));
    await nextTick();
    assert.equal(document.querySelector('.md-tooltip-bubble.is-visible'), null);
    await wait(45);
    await nextTick();
    const bubble = document.querySelector('.md-tooltip-bubble.is-visible');
    assert.ok(bubble);
    assert.equal(bubble.textContent, '排序方式');
    assert.equal(bubble.getAttribute('role'), 'tooltip');

    // Escape 立即关闭
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    assert.equal(document.querySelector('.md-tooltip-bubble.is-visible'), null);

    // 再次打开后 pointerdown 立即关闭
    anchor.dispatchEvent(makePointerEvent('pointerenter', { pointerType: 'mouse', trusted: true }));
    await wait(45);
    await nextTick();
    assert.ok(document.querySelector('.md-tooltip-bubble.is-visible'));
    anchor.dispatchEvent(makePointerEvent('pointerdown', { pointerType: 'mouse', trusted: true }));
    await nextTick();
    assert.equal(document.querySelector('.md-tooltip-bubble.is-visible'), null);

    // 再次打开后 scroll 立即关闭
    anchor.dispatchEvent(makePointerEvent('pointerenter', { pointerType: 'mouse', trusted: true }));
    await wait(45);
    await nextTick();
    assert.ok(document.querySelector('.md-tooltip-bubble.is-visible'));
    window.dispatchEvent(new window.Event('scroll', { bubbles: true }));
    await nextTick();
    assert.equal(document.querySelector('.md-tooltip-bubble.is-visible'), null);
  } finally {
    app.unmount();
    host.remove();
  }
});

test('键盘 :focus-visible 立即显示，focusout 隐藏，普通聚焦不误触', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({
    render: () => h(MdTooltip, { label: '搜索', delay: 300 }, {
      default: () => h('button', { type: 'button', id: 'btn-focus' }, '搜索')
    })
  });
  app.mount(host);
  try {
    const btn = host.querySelector('#btn-focus');
    let focusVisible = false;
    const origMatches = btn.matches.bind(btn);
    btn.matches = selector => (selector === ':focus-visible' ? focusVisible : origMatches(selector));

    // 非 focus-visible 不显示
    btn.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }));
    await nextTick();
    assert.equal(document.querySelector('.md-tooltip-bubble.is-visible'), null);

    // focus-visible 立即显示
    focusVisible = true;
    btn.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }));
    await nextTick();
    await nextTick();
    assert.equal(document.querySelector('.md-tooltip-bubble.is-visible')?.textContent, '搜索');

    // focusout 关闭
    btn.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
    await nextTick();
    assert.equal(document.querySelector('.md-tooltip-bubble.is-visible'), null);
  } finally {
    app.unmount();
    host.remove();
  }
});

test('disabled prop 或禁用按钮阻止显示，并在变为 disabled 时立即关闭', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const disabled = ref(false);
  const btnDisabled = ref(true);
  const app = createApp({
    render: () => h(MdTooltip, { label: '删除', delay: 0, disabled: disabled.value }, {
      default: () => h('button', { type: 'button', disabled: btnDisabled.value }, '删除')
    })
  });
  app.mount(host);
  try {
    const anchor = host.querySelector('.md-tooltip-anchor');

    // 内部按钮 disabled 时不显示
    anchor.dispatchEvent(makePointerEvent('pointerenter'));
    await nextTick();
    await nextTick();
    assert.equal(document.querySelector('.md-tooltip-bubble.is-visible'), null);

    // 启用按钮后正常显示
    btnDisabled.value = false;
    await nextTick();
    anchor.dispatchEvent(makePointerEvent('pointerenter'));
    await nextTick();
    await nextTick();
    assert.ok(document.querySelector('.md-tooltip-bubble.is-visible'));

    // disabled prop 切为 true 时立即关闭
    disabled.value = true;
    await nextTick();
    assert.equal(document.querySelector('.md-tooltip-bubble.is-visible'), null);
  } finally {
    app.unmount();
    host.remove();
  }
});

test('全局单例互斥：打开第二个 tooltip 会立即关闭前一个', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({
    render: () => h('div', [
      h(MdTooltip, { label: '第一个', delay: 0 }, { default: () => h('button', { type: 'button' }, 'A') }),
      h(MdTooltip, { label: '第二个', delay: 0 }, { default: () => h('button', { type: 'button' }, 'B') })
    ])
  });
  app.mount(host);
  try {
    const [anchorA, anchorB] = host.querySelectorAll('.md-tooltip-anchor');
    anchorA.dispatchEvent(makePointerEvent('pointerenter'));
    await nextTick();
    await nextTick();
    assert.equal(document.querySelectorAll('.md-tooltip-bubble.is-visible').length, 1);
    assert.equal(document.querySelector('.md-tooltip-bubble.is-visible').textContent, '第一个');

    anchorB.dispatchEvent(makePointerEvent('pointerenter'));
    await nextTick();
    await nextTick();
    const visible = document.querySelectorAll('.md-tooltip-bubble.is-visible');
    assert.equal(visible.length, 1);
    assert.equal(visible[0].textContent, '第二个');
  } finally {
    app.unmount();
    host.remove();
  }
});

test('在 <dialog> 内 Teleport 到所在 dialog，并调用原生 Popover API', async () => {
  const showCalls = [];
  const hideCalls = [];
  const proto = window.HTMLElement.prototype;
  const origShow = proto.showPopover;
  const origHide = proto.hidePopover;
  proto.showPopover = function () { showCalls.push(this); };
  proto.hidePopover = function () { hideCalls.push(this); };

  const dialog = document.createElement('dialog');
  document.body.appendChild(dialog);
  const app = createApp({
    render: () => h(MdTooltip, { label: '弹窗内按钮', delay: 0 }, {
      default: () => h('button', { type: 'button' }, '操作')
    })
  });
  app.mount(dialog);
  try {
    const anchor = dialog.querySelector('.md-tooltip-anchor');
    anchor.dispatchEvent(makePointerEvent('pointerenter'));
    await nextTick();
    await nextTick();

    const bubble = dialog.querySelector('.md-tooltip-bubble.is-visible');
    assert.ok(bubble, '气泡应 Teleport 到所在 dialog 内');
    assert.equal(bubble.getAttribute('popover'), 'manual');
    assert.equal(showCalls.length, 1);
    assert.equal(showCalls[0], bubble);

    anchor.dispatchEvent(makePointerEvent('pointerdown'));
    await nextTick();
    assert.equal(hideCalls.length, 1);
    assert.equal(hideCalls[0], bubble);
  } finally {
    app.unmount();
    dialog.remove();
    if (origShow === undefined) delete proto.showPopover; else proto.showPopover = origShow;
    if (origHide === undefined) delete proto.hidePopover; else proto.hidePopover = origHide;
  }
});

test('视口溢出自动翻转（上下 / 左右）并保持 8px 安全边距', async () => {
  const origInnerWidth = window.innerWidth;
  const origInnerHeight = window.innerHeight;
  window.innerWidth = 400;
  window.innerHeight = 300;

  const origGetRect = window.HTMLElement.prototype.getBoundingClientRect;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains('md-tooltip-bubble')) {
      return { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 26, width: 100, height: 26, toJSON() {} };
    }
    return origGetRect.call(this);
  };

  const host = document.createElement('div');
  document.body.appendChild(host);
  const placement = ref('bottom');
  const app = createApp({
    render: () => h(MdTooltip, { label: '边界测试', delay: 0, placement: placement.value }, {
      default: () => h('button', { type: 'button', id: 'edge-btn' }, '边界')
    })
  });
  app.mount(host);
  try {
    const anchor = host.querySelector('.md-tooltip-anchor');
    const btn = host.querySelector('#edge-btn');

    // 底部与左边缘：bottom 应翻转为 top，left 应钳位到 8px
    mockRect(btn, { left: 2, top: 268, width: 32, height: 28 });
    anchor.dispatchEvent(makePointerEvent('pointerenter'));
    await nextTick();
    await nextTick();
    let bubble = document.querySelector('.md-tooltip-bubble.is-visible');
    assert.ok(bubble.classList.contains('is-top'));
    assert.equal(bubble.style.left, '8px');
    assert.equal(bubble.style.top, '234px'); // 268 - 26 - 8

    // 关闭后测试右边缘：placement=right 应翻转为 left
    anchor.dispatchEvent(makePointerEvent('pointerdown'));
    await nextTick();
    placement.value = 'right';
    await nextTick();
    mockRect(btn, { left: 360, top: 120, width: 32, height: 32 });
    anchor.dispatchEvent(makePointerEvent('pointerenter'));
    await nextTick();
    await nextTick();
    bubble = document.querySelector('.md-tooltip-bubble.is-visible');
    assert.ok(bubble.classList.contains('is-left'));
    assert.equal(bubble.style.left, '254px'); // 360 - 100 - 6
  } finally {
    app.unmount();
    host.remove();
    window.HTMLElement.prototype.getBoundingClientRect = origGetRect;
    window.innerWidth = origInnerWidth;
    window.innerHeight = origInnerHeight;
  }
});
