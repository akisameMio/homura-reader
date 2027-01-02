import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';
import { transform } from 'esbuild';

const MD_FADE_TEXT_STUB = `const MdFadeText = { props: { tag: { default: 'span' }, lines: { default: 1 } }, template: '<component :is="tag" class="md-fade-text"><slot /></component>' };`;

const { window } = new JSDOM('<meta id="homuraThemeColor"><div id="app"></div>', {
  url: 'http://localhost/',
  pretendToBeVisual: true
});
Object.assign(globalThis, {
  window, document: window.document, localStorage: window.localStorage,
  Element: window.Element, HTMLElement: window.HTMLElement, SVGElement: window.SVGElement,
  getComputedStyle: window.getComputedStyle.bind(window)
});
const frames = new Map();
let frameId = 0;
let frameTime = 0;
globalThis.requestAnimationFrame = window.requestAnimationFrame = callback => {
  frames.set(++frameId, callback);
  return frameId;
};
globalThis.cancelAnimationFrame = window.cancelAnimationFrame = id => frames.delete(id);
let reducedMotion = false;
window.matchMedia = query => ({ matches: query.includes('prefers-reduced-motion') && reducedMotion, addEventListener() {}, removeEventListener() {} });
const { createApp, h, reactive, nextTick } = await import('vue');
const { createPinia, disposePinia } = await import('pinia');
const { useThemeStore } = await import('../src/stores/theme.ts');
const {
  advanceReaderProgress,
  playReaderOpening,
  playShelfToReaderSplash,
  READER_FLIGHT_DURATION,
  READER_FLIGHT_EASE,
  READER_FLIGHT_FAST_SETTLE_MS,
  READER_OPEN_DURATION,
  READER_OPEN_EASE,
  READER_OPEN_EASE_FALLBACK,
  READER_OPEN_SPRINT_MS,
  sprintReaderProgress
} = await import('../src/services/readerTransition.ts');
const require = createRequire(import.meta.url);
const source = await readFile(new URL('../src/components/ReaderLoadingPage.vue', import.meta.url), 'utf8');
const tokens = await readFile(new URL('../src/assets/styles/tokens.css', import.meta.url), 'utf8');
const paperColors = Object.fromEntries(['--md-parchment-paper', '--md-reader-green-paper'].map(token => [token, tokens.match(new RegExp(`${token}:\\s*([^;]+);`))[1]]));
for (const [token, color] of Object.entries(paperColors)) document.documentElement.style.setProperty(token, color);
const { descriptor } = parse(source);
let compiled = compileScript(descriptor, { id: 'reader-loading-surface-test', inlineTemplate: true }).content;
compiled = compiled.replace(/from ["']vue["']/g, `from '${pathToFileURL(require.resolve('vue')).href}'`);
compiled = compiled.replace("import MdFadeText from './MdFadeText.vue';", MD_FADE_TEXT_STUB);
compiled = compiled.replace(/from '(\.\.\/[^']+\.ts)'/g, (_, path) => `from '${new URL('../src/components/' + path, import.meta.url).href}'`);
const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
const { default: ReaderLoadingPage } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

function paintFrame(dt = 16) {
  frameTime = Math.max(frameTime, performance.now()) + dt;
  const callbacks = [...frames.values()];
  frames.clear();
  callbacks.forEach(callback => callback(frameTime));
  return nextTick();
}

async function fixture(run, { paper = 'parchment', mode = 'light', reduced = false } = {}) {
  reducedMotion = reduced;
  localStorage.clear();
  const chrome = [];
  window.__TAURI__ = { window: { getCurrentWindow: () => ({
    setTheme: async value => chrome.push(['theme', value]),
    setBackgroundColor: async value => chrome.push(['canvas', value])
  }) } };
  const pinia = createPinia();
  const theme = useThemeStore(pinia);
  theme.setSurfaceMode(mode, true);
  theme.setPureBlackMode(mode === 'dark');
  theme.setReaderSurfaceMode(paper);
  const props = reactive({ visible: false, reveal: false, phase: 'loading', title: '测试书籍', cover: '' });
  const app = createApp({ render: () => h(ReaderLoadingPage, props) });
  app.use(pinia);
  app.mount('#app');
  try { await run({ theme, chrome, props, app }); }
  finally { if (app._instance) app.unmount(); disposePinia(pinia); }
}

test('加载页出现即同步纸面和原生标题栏，数据提前就绪不会再改变背景', async () => {
  for (const mode of ['light', 'dark']) {
    for (const [paper, token] of [['parchment', '--md-parchment-paper'], ['green', '--md-reader-green-paper']]) {
      await fixture(async ({ theme, chrome, props }) => {
        props.visible = true;
        await nextTick();
        const root = document.querySelector('.rlp-root');
        assert.ok(root.classList.contains('reader-surface'));
        assert.equal(root.dataset.readerMode, paper);
        assert.deepEqual(chrome.slice(-2), [['theme', 'light'], ['canvas', paperColors[token]]]);
        theme.setReaderActive(true);
        assert.equal(document.getElementById('homuraThemeColor').content, paperColors[token]);
        props.reveal = true;
        props.visible = false;
        await nextTick();
        await paintFrame();
        await paintFrame();
        assert.equal(document.querySelector('.rlp-root'), null);
        assert.deepEqual(chrome.at(-1), ['canvas', paperColors[token]]);
        theme.setReaderActive(false);
        assert.deepEqual(chrome.at(-1), ['canvas', mode === 'dark' ? '#000000' : '#F2F1F5']);
      }, { mode, paper, reduced: true });
    }
  }
});

test('加载错误采用等比封面微缩退场与错误内容柔和浮现，揭幕后接管返回层并同帧恢复标题栏配色', () => fixture(async ({ theme, chrome, props }) => {
  const originalAnimate = window.HTMLElement.prototype.animate;
  const originalSetTimeout = window.setTimeout;
  const originalClearTimeout = window.clearTimeout;
  const timers = new Map();
  let timerId = 0;
  window.setTimeout = callback => { timers.set(++timerId, callback); return timerId; };
  window.clearTimeout = id => timers.delete(id);
  const animations = [];
  window.HTMLElement.prototype.animate = function (keyframes, timing) {
    let finish;
    const finished = new Promise(resolve => { finish = resolve; });
    const anim = { element: this, keyframes, timing, finished, finish, cancel: finish };
    animations.push(anim);
    return anim;
  };
  try {
    props.visible = true;
    await nextTick();
    assert.equal(document.querySelector('.rlp-error-mask'), null);
    props.phase = 'error';
    theme.setReaderSurfaceMode('green');
    await nextTick();
    await nextTick();
    const errorMask = document.querySelector('.rlp-error-mask');
    const errorSurface = errorMask.querySelector('.rlp-surface.has-error');
    const cover = document.querySelector('.rlp-cover');
    assert.ok(errorMask && errorSurface && cover);
    assert.equal(errorMask.dataset.readerMode, 'green');
    assert.equal(errorMask.classList.contains('is-opening'), true);
    assert.equal(errorMask.classList.contains('reader-dismiss-layer'), false);
    assert.equal(document.querySelector('.rlp-root').dataset.openingMotion, 'clear');

    for (const callback of [...timers.values()]) callback();
    timers.clear();
    await new Promise(setImmediate);
    await new Promise(setImmediate);

    assert.equal(document.querySelector('.rlp-root').dataset.openingMotion, 'expand');
    assert.equal(errorMask.style.opacity, '1');
    const coverAnim = animations.find(anim => anim.element === cover);
    const surfaceAnim = animations.find(anim => anim.element === errorSurface);
    assert.ok(coverAnim && surfaceAnim);
    assert.equal(coverAnim.keyframes.at(-1).transform, 'translate3d(0px, -10px, 0px) scale(0.92)');
    assert.equal(coverAnim.keyframes.at(-1).opacity, 0);
    assert.equal(surfaceAnim.keyframes[0].opacity, 0);
    assert.equal(surfaceAnim.keyframes.at(-1).opacity, 1);

    animations.forEach(anim => anim.finish());
    await new Promise(setImmediate);
    await paintFrame();
    await paintFrame();
    await nextTick();
    assert.equal(document.querySelector('.rlp-root'), null);
    assert.equal(errorMask.classList.contains('is-opening'), false);
    assert.equal(errorMask.classList.contains('reader-dismiss-layer'), true);
    assert.deepEqual(chrome.at(-1), ['canvas', paperColors['--md-reader-green-paper']]);

    // 从失败页点击重新加载时，背景保持不透明（is-instant），避免底下书架透出
    props.phase = 'loading';
    await nextTick();
    assert.equal(document.querySelector('.rlp-error-mask'), null);
    assert.equal(document.querySelector('.rlp-entry-backdrop').classList.contains('is-instant'), true);
    assert.equal(document.querySelector('.rlp-cover-stack').classList.contains('is-retry-enter'), true);

    props.phase = 'error';
    await nextTick();
    await nextTick();
    for (const callback of [...timers.values()]) callback();
    timers.clear();
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    animations.forEach(anim => anim.finish());
    await new Promise(setImmediate);
    await paintFrame();
    await paintFrame();
    await nextTick();
    const retryErrorMask = document.querySelector('.rlp-error-mask');
    assert.ok(retryErrorMask);

    props.dismissing = true;
    await nextTick();
    assert.equal(retryErrorMask.hasAttribute('inert'), true);
    assert.deepEqual(chrome.slice(-2), [['theme', 'dark'], ['canvas', '#000000']]);
    props.visible = false;
    props.dismissing = false;
    await nextTick();
    assert.equal(document.querySelector('.rlp-error-mask'), null);
    assert.deepEqual(chrome.slice(-2), [['theme', 'dark'], ['canvas', '#000000']]);
  } finally {
    window.HTMLElement.prototype.animate = originalAnimate;
    window.setTimeout = originalSetTimeout;
    window.clearTimeout = originalClearTimeout;
  }
}, { mode: 'dark' }));

test('减少动效时快速重新打开加载页不会被旧离场定时器关闭，卸载后释放标题栏配色', () => fixture(async ({ theme, chrome, props, app }) => {
  props.visible = true;
  await nextTick();
  props.visible = false;
  await nextTick();
  props.visible = true;
  await nextTick();
  assert.ok(document.querySelector('.rlp-root'));
  theme.setReaderSurfaceMode('settings');
  assert.deepEqual(chrome.at(-1), ['canvas', '#000000']);
  theme.setReaderSurfaceMode('parchment');
  assert.deepEqual(chrome.at(-1), ['canvas', paperColors['--md-parchment-paper']]);
  app.unmount();
  assert.deepEqual(chrome.at(-1), ['canvas', '#000000']);
}, { mode: 'dark', reduced: true }));


test('等待进度随时间推进，60Hz 与 120Hz 均单调且不会提前跑满', () => {
  const simulate = hz => {
    let display = 0;
    const samples = [];
    for (let frame = 0; frame < 120 * hz; frame++) {
      const rendering = frame >= 3 * hz && frame < 119 * hz;
      const next = advanceReaderProgress(display, rendering, 1 / hz, true);
      assert.ok(next >= display && next < 100);
      display = next;
      if ((frame + 1) % hz === 0) samples.push(display);
    }
    assert.ok(samples[0] > 28 && samples[2] < 72);
    assert.ok(samples[4] > samples[3] && samples[118] <= 92);
    assert.equal(samples[118], samples[119]);
    return samples;
  };
  const sixty = simulate(60);
  const oneTwenty = simulate(120);
  sixty.forEach((value, index) => assert.ok(Math.abs(value - oneTwenty[index]) < 0.08));
  for (const from of [0, 28, 72, 92]) {
    assert.ok(sprintReaderProgress(from, 80) < 100);
    assert.equal(sprintReaderProgress(from, READER_OPEN_SPRINT_MS), 100);
  }
});

test('真正满格后才清场，取消后不再绘制或触发旧揭幕', () => fixture(async ({ chrome, props }) => {
  const surface = document.createElement('div');
  document.body.append(surface);
  const originalAnimate = window.HTMLElement.prototype.animate;
  let clearCount = 0;
  window.HTMLElement.prototype.animate = function () {
    assert.ok(this.classList.contains('rlp-meta'));
    assert.equal(document.querySelector('.rlp-bar').getAttribute('aria-valuenow'), '100');
    clearCount++;
    return { finished: new Promise(() => {}), cancel() {} };
  };
  try {
    props.visible = true;
    await nextTick();
    await paintFrame();
    props.frame = { mask: surface, cover: null, knownCover: false };
    props.reveal = true;
    props.visible = false;
    await nextTick();
    await paintFrame(110);
    assert.equal(clearCount, 0);
    assert.equal(document.querySelector('.rlp-bar i').style.transform, 'scaleX(1)');
    await paintFrame();
    assert.equal(clearCount, 1);
    assert.equal(document.querySelector('.rlp-root').dataset.openingMotion, 'clear');

    props.reveal = false;
    await nextTick();
    await paintFrame();
    assert.equal(document.querySelector('.rlp-root'), null);
    assert.deepEqual(chrome.at(-1), ['canvas', '#F2F1F5']);

    props.visible = true;
    await nextTick();
    await paintFrame();
    assert.ok(Number(document.querySelector('.rlp-bar').getAttribute('aria-valuenow')) < 100);
    assert.equal(clearCount, 1);
  } finally {
    surface.remove();
    window.HTMLElement.prototype.animate = originalAnimate;
  }
}));

test('飞行封面独占绘制，落位或取消时同步交还两端', async () => {
  reducedMotion = false;
  const source = document.createElement('div');
  const layer = document.createElement('div');
  const shadow = document.createElement('div');
  const target = document.createElement('div');
  shadow.append(target);
  layer.append(shadow);
  document.body.append(source, layer);
  source.getBoundingClientRect = () => ({ left: 10, top: 20, width: 90, height: 120 });
  target.getBoundingClientRect = () => ({ left: 160, top: 200, width: 160, height: 160 });
  const animate = window.HTMLElement.prototype.animate;
  const animations = [];
  window.HTMLElement.prototype.animate = function (keyframes) {
    let finish;
    const finished = new Promise(resolve => { finish = resolve; });
    animations.push({ keyframes, finish });
    return { finished, cancel: finish };
  };
  try {
    for (const cancelled of [false, true]) {
      const flight = playShelfToReaderSplash(source, target, layer);
      assert.equal(source.style.opacity, '0');
      assert.equal(target.style.opacity, '0');
      const flying = layer.querySelector('.rlp-flying-cover');
      assert.ok(flying);
      assert.equal(flying.style.filter, '');
      assert.ok(flying.querySelector('.rlp-flying-shadow'));
      assert.equal(animations.at(-2).keyframes[1].transform, 'translate3d(0px, 0px, 0px) scale(1)');
      assert.equal(animations.at(-1).keyframes[1].clipPath, 'inset(0px 0px round 0px)');
      if (cancelled) flight.cancel();
      else animations.at(-2).finish();
      await flight.finished;
      assert.equal(layer.querySelector('.rlp-flying-cover'), null);
      assert.equal(source.style.opacity, '');
      assert.equal(target.style.opacity, '');
    }
  } finally {
    window.HTMLElement.prototype.animate = animate;
    source.remove();
    layer.remove();
  }
});

test('展开终点实际绘制后才交接加载层', () => fixture(async ({ props }) => {
  const mask = document.createElement('div');
  const readerImage = document.createElement('img');
  mask.append(readerImage);
  document.body.append(mask);
  const rect = (left, top, width, height) => new window.DOMRect(left, top, width, height);
  mask.getBoundingClientRect = () => rect(0, 0, 400, 800);
  const originalAnimate = window.HTMLElement.prototype.animate;
  const animations = [];
  window.HTMLElement.prototype.animate = function (keyframes, timing) {
    assert.equal(timing.fill, 'both');
    let finish;
    const finished = new Promise(resolve => { finish = resolve; });
    const animation = { element: this, keyframes, finished, finish, cancel: finish };
    animations.push(animation);
    return animation;
  };
  try {
    props.visible = true;
    await nextTick();
    document.querySelector('.rlp-cover').getBoundingClientRect = () => rect(120, 280, 160, 240);
    props.frame = { mask, cover: null, knownCover: false };
    props.reveal = true;
    props.visible = false;
    await nextTick();
    await paintFrame(110);
    await paintFrame();
    assert.equal(animations.length, 1);
    animations[0].finish();
    await new Promise(setImmediate);
    const clip = animations.find(animation => animation.element === mask);
    assert.equal(clip.keyframes.at(-1).clipPath, 'inset(0px round 0px)');
    await paintFrame(375);
    assert.ok(document.querySelector('.rlp-root'));
    animations.forEach(animation => animation.finish());
    await new Promise(setImmediate);
    await paintFrame();
    assert.ok(document.querySelector('.rlp-root'));
    await paintFrame();
    await nextTick();
    assert.equal(document.querySelector('.rlp-root'), null);
    assert.equal(mask.firstElementChild, readerImage);
  } finally {
    mask.remove();
    window.HTMLElement.prototype.animate = originalAnimate;
  }
}));

test('Android 低开销飞行动画只使用 transform 与静态 boxShadow，无 clipPath 且解析估算 bottom', async () => {
  reducedMotion = false;
  const animate = window.HTMLElement.prototype.animate;
  const rect = (left, top, width, height) => new window.DOMRect(left, top, width, height);

  for (const sameAspect of [true, false]) {
    const source = document.createElement('div');
    const layer = document.createElement('div');
    const target = document.createElement('div');
    layer.append(target);
    document.body.append(source, layer);
    source.getBoundingClientRect = () => (sameAspect ? rect(20, 400, 80, 120) : rect(20, 400, 100, 100));
    target.getBoundingClientRect = () => rect(120, 160, 160, 240);
    layer.getBoundingClientRect = () => rect(0, 0, 400, 800);

    const animations = [];
    let progress = 0;
    window.HTMLElement.prototype.animate = function (keyframes, timing) {
      let finish;
      const finished = new Promise(resolve => { finish = resolve; });
      const anim = {
        element: this,
        keyframes,
        timing,
        finished,
        currentTime: 0,
        effect: { getComputedTiming: () => ({ progress }) },
        updatePlaybackRate() {},
        finish,
        cancel: finish
      };
      animations.push(anim);
      return anim;
    };

    try {
      for (const cancelled of [false, true]) {
        animations.length = 0;
        progress = 0;
        const flight = playShelfToReaderSplash(source, target, layer, true);
        assert.ok(flight);
        const flying = layer.querySelector('.rlp-flying-cover');
        assert.ok(flying);
        assert.equal(flying.style.filter, '');
        assert.equal(flying.style.boxShadow, 'var(--rlp-flight-box-shadow)');
        assert.equal(source.style.opacity, '0');
        assert.equal(target.style.opacity, '0');
        assert.equal(animations.length, sameAspect ? 1 : 2);
        for (const anim of animations) {
          for (const frame of anim.keyframes) {
            assert.equal(frame.clipPath, undefined);
            assert.equal(typeof frame.transform, 'string');
          }
        }
        let layoutRead = false;
        flying.getBoundingClientRect = () => {
          layoutRead = true;
          return rect(0, 0, 0, 0);
        };
        const b0 = flight.bottom;
        progress = 0.5;
        const b50 = flight.bottom;
        progress = 1;
        const b100 = flight.bottom;
        assert.equal(layoutRead, false);
        const expectedB0 = sameAspect ? 520 : 500;
        assert.equal(b0, expectedB0);
        assert.ok(b50 < b0 && b50 > b100);
        assert.equal(b100, 400);

        if (cancelled) flight.cancel();
        else animations[0].finish();
        await flight.finished;
        assert.equal(layer.querySelector('.rlp-flying-cover'), null);
        assert.equal(source.style.opacity, '');
        assert.equal(target.style.opacity, '');
      }
    } finally {
      window.HTMLElement.prototype.animate = animate;
      source.remove();
      layer.remove();
    }
  }
});

test('Android 低开销揭幕：非共享分支无 clipPath 动画，共享分支置 opacity 为 1 并无缝交接', async () => {
  reducedMotion = false;
  const originalAnimate = window.HTMLElement.prototype.animate;
  const originalImage = globalThis.Image;
  const originalDOMRect = globalThis.DOMRect;
  const originalGlobalComputedStyle = globalThis.getComputedStyle;
  const originalWindowComputedStyle = window.getComputedStyle;
  const rect = (left, top, width, height) => new window.DOMRect(left, top, width, height);

  for (const sharedMode of [false, true]) {
    globalThis.DOMRect = window.DOMRect;
    const mask = document.createElement('div');
    const backdrop = document.createElement('div');
    const underlay = document.createElement('div');
    const tint = document.createElement('div');
    underlay.append(tint);
    const face = document.createElement('div');
    const shadow = document.createElement('div');
    const meta = document.createElement('div');
    document.body.append(mask, backdrop, underlay, face, shadow, meta);

    mask.getBoundingClientRect = () => rect(0, 0, 400, 800);
    face.getBoundingClientRect = () => rect(120, 280, 160, 240);

    let targetImg = null;
    if (sharedMode) {
      face.style.borderRadius = '12px';
      const sourceImg = document.createElement('img');
      Object.defineProperty(sourceImg, 'naturalWidth', { value: 160, configurable: true });
      Object.defineProperty(sourceImg, 'naturalHeight', { value: 240, configurable: true });
      sourceImg.decode = async () => {};
      face.append(sourceImg);

      targetImg = document.createElement('img');
      targetImg.src = 'blob:cover';
      Object.defineProperty(targetImg, 'currentSrc', { value: 'blob:cover', configurable: true });
      Object.defineProperty(targetImg, 'naturalWidth', { value: 320, configurable: true });
      Object.defineProperty(targetImg, 'naturalHeight', { value: 480, configurable: true });
      targetImg.getBoundingClientRect = () => rect(40, 100, 320, 480);
      mask.append(targetImg);

      globalThis.Image = function MockImage() {
        const img = document.createElement('img');
        Object.defineProperty(img, 'naturalWidth', { value: 320, configurable: true });
        Object.defineProperty(img, 'naturalHeight', { value: 480, configurable: true });
        img.decode = () => Promise.resolve();
        return img;
      };
      globalThis.getComputedStyle = window.getComputedStyle = el => {
        if (el === targetImg) {
          return {
            objectFit: 'contain',
            objectPosition: '50% 50%',
            backgroundColor: 'rgba(0, 0, 0, 0)',
            boxShadow: 'none',
            borderTopLeftRadius: '0px',
            filter: 'none'
          };
        }
        if (el === face) {
          return { borderTopLeftRadius: face.style.borderTopLeftRadius || '12px' };
        }
        return originalWindowComputedStyle.call(window, el);
      };
    }

    const animations = [];
    window.HTMLElement.prototype.animate = function (keyframes, timing) {
      let finish;
      const finished = new Promise(resolve => { finish = resolve; });
      const anim = { element: this, keyframes, timing, finished, finish, cancel: finish };
      animations.push(anim);
      return anim;
    };

    let expanded = false;
    let finishedCount = 0;
    try {
      const opening = playReaderOpening({
        backdrop,
        underlay,
        face,
        shadow,
        meta,
        frame: { mask, cover: targetImg, knownCover: sharedMode },
        onExpand: () => { expanded = true; },
        onFinish: () => { finishedCount++; },
        lowPower: true
      });
      assert.ok(opening);
      assert.equal(animations.length, 1);
      animations[0].finish();
      await new Promise(setImmediate);
      await new Promise(setImmediate);

      assert.equal(expanded, true);
      const expandAnimations = animations.slice(1);
      assert.ok(expandAnimations.length > 0);
      if (sharedMode) {
        assert.equal(mask.style.opacity, '1');
        assert.equal(mask.style.clipPath, 'none');
        assert.equal(face.style.borderRadius, '0px');
        assert.equal(face.querySelectorAll('img').length, 2);
        assert.equal(expandAnimations.some(a => a.element === targetImg), false);
        assert.equal(expandAnimations.filter(a => a.element === mask).length, 0);
        const faceAnims = expandAnimations.filter(a => a.element === face);
        assert.equal(faceAnims.length, 2);
        assert.equal(faceAnims.every(a => a.keyframes.every(k => k.opacity === undefined)), true);
        assert.ok(faceAnims.some(a => a.keyframes.every(k => typeof k.transform === 'string')));
        const faceClip = faceAnims.find(a => a.keyframes.every(k => typeof k.clipPath === 'string'));
        assert.ok(faceClip);
        assert.equal(faceClip.keyframes[0].clipPath, 'inset(0px round 12px)');
        assert.equal(faceClip.keyframes[1].clipPath, 'inset(0px round 0px)');
        const shadowAnims = expandAnimations.filter(a => a.element === shadow);
        assert.equal(shadowAnims.length, 1);
        assert.equal(shadowAnims[0].keyframes[0].transform, undefined);
        assert.equal(targetImg.style.opacity, '0');
      } else {
        for (const anim of expandAnimations) {
          for (const frame of anim.keyframes) {
            assert.equal(frame.clipPath, undefined);
          }
        }
        assert.equal(mask.style.clipPath, 'none');
        assert.ok(expandAnimations.some(a => a.element === mask && a.keyframes.some(k => k.transform)));
      }

      expandAnimations.forEach(anim => anim.finish());
      await new Promise(setImmediate);
      if (sharedMode) assert.equal(targetImg.style.opacity, '1');
      await paintFrame();
      await paintFrame();
      assert.equal(finishedCount, 1);
      opening.cancel();
      if (sharedMode) {
        assert.equal(face.querySelectorAll('img').length, 1);
        assert.equal(face.style.borderRadius, '12px');
      }
    } finally {
      window.HTMLElement.prototype.animate = originalAnimate;
      globalThis.Image = originalImage;
      globalThis.DOMRect = originalDOMRect;
      globalThis.getComputedStyle = originalGlobalComputedStyle;
      window.getComputedStyle = originalWindowComputedStyle;
      mask.remove();
      backdrop.remove();
      underlay.remove();
      face.remove();
      shadow.remove();
      meta.remove();
    }
  }
});

test('开书封面飞行与展开揭幕默认使用临界阻尼物理弹簧 linear() 曲线，旧端自动降级回贝塞尔', async () => {
  reducedMotion = false;
  const originalAnimate = window.HTMLElement.prototype.animate;
  const originalCSS = globalThis.CSS;
  const rect = (left, top, width, height) => new window.DOMRect(left, top, width, height);

  assert.ok(READER_FLIGHT_EASE.startsWith('linear('));
  assert.ok(READER_OPEN_EASE.startsWith('linear('));

  for (const linearSupported of [true, false]) {
    globalThis.CSS = { supports: (prop) => prop === 'animation-timing-function' && linearSupported };
    const source = document.createElement('div');
    const layer = document.createElement('div');
    const target = document.createElement('div');
    const mask = document.createElement('div');
    const backdrop = document.createElement('div');
    const underlay = document.createElement('div');
    const face = document.createElement('div');
    const shadow = document.createElement('div');
    const meta = document.createElement('div');
    layer.append(target);
    document.body.append(source, layer, mask, backdrop, underlay, face, shadow, meta);
    source.getBoundingClientRect = () => rect(20, 400, 90, 120);
    target.getBoundingClientRect = () => rect(120, 180, 160, 220);
    layer.getBoundingClientRect = () => rect(0, 0, 400, 800);
    mask.getBoundingClientRect = () => rect(0, 0, 400, 800);
    face.getBoundingClientRect = () => rect(120, 280, 160, 240);

    const animations = [];
    window.HTMLElement.prototype.animate = function (keyframes, timing) {
      let finish;
      const finished = new Promise(resolve => { finish = resolve; });
      const anim = { element: this, keyframes, timing, finished, finish, cancel: finish };
      animations.push(anim);
      return anim;
    };

    try {
      const flight = playShelfToReaderSplash(source, target, layer, false);
      assert.ok(flight);
      assert.equal(animations[0].timing.duration, READER_FLIGHT_DURATION);
      assert.equal(animations[0].timing.easing, linearSupported ? READER_FLIGHT_EASE : READER_OPEN_EASE_FALLBACK);
      flight.cancel();
      await flight.finished;

      animations.length = 0;
      const opening = playReaderOpening({
        backdrop,
        underlay,
        face,
        shadow,
        meta,
        frame: { mask, cover: null, knownCover: false },
        onExpand: () => {},
        onFinish: () => {},
        lowPower: false
      });
      assert.ok(opening);
      animations[0].finish();
      await new Promise(setImmediate);
      await new Promise(setImmediate);
      const maskAnim = animations.find(a => a.element === mask);
      assert.ok(maskAnim);
      assert.equal(maskAnim.timing.duration, READER_OPEN_DURATION);
      assert.equal(maskAnim.timing.easing, linearSupported ? READER_OPEN_EASE : READER_OPEN_EASE_FALLBACK);
      const faceFadeAnim = animations.find(a => a.element === face && a.keyframes.some(k => k.opacity === 0));
      assert.ok(faceFadeAnim);
      assert.equal(faceFadeAnim.timing.duration, READER_OPEN_DURATION * 0.55);
      const shadowAnims = animations.filter(a => a.element === shadow);
      assert.equal(shadowAnims.length, 1);
      assert.equal(shadowAnims[0].keyframes[0].transform, undefined);
      assert.ok(READER_FLIGHT_FAST_SETTLE_MS >= 270);
      opening.cancel();
    } finally {
      window.HTMLElement.prototype.animate = originalAnimate;
      globalThis.CSS = originalCSS;
      source.remove();
      layer.remove();
      mask.remove();
      backdrop.remove();
      underlay.remove();
      face.remove();
      shadow.remove();
      meta.remove();
    }
  }
});
