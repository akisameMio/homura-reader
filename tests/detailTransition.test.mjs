import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  DETAIL_CLOSE_DURATION,
  DETAIL_CLOSE_EASE,
  DETAIL_CLOSE_EASE_FALLBACK,
  DETAIL_COVER_FILTER_DESKTOP,
  DETAIL_COVER_FILTER_DESKTOP_ZERO,
  DETAIL_COVER_SHADOW_ANDROID,
  DETAIL_COVER_SHADOW_ANDROID_ZERO,
  DETAIL_COVER_SHADOW_DESKTOP,
  DETAIL_COVER_SHADOW_DESKTOP_ZERO,
  DETAIL_FALLBACK_CLOSE_DURATION,
  DETAIL_OPEN_DURATION,
  DETAIL_OPEN_EASE,
  DETAIL_OPEN_EASE_FALLBACK,
  createDetailFallbackTransition,
  createDetailTransition,
  isCompactDetailAnchor,
  isHeroCoverVisible,
  measureDetailAnchor,
  resolveDetailBackLayer
} from '../src/composables/useDetailTransition.ts';
import { playSharedCoverFlight } from '../src/services/readerTransition.ts';

function setupDom({ reduced = false, clipSupported = true } = {}) {
  const dom = new JSDOM(`
    <div class="library-back-layer">
      <div id="column">
        <main class="library-scroll" style="padding-left: 252px">
          <div id="card" style="border-top-left-radius: 16px"></div>
        </main>
      </div>
    </div>
    <div id="layer">
      <div id="scrim"></div>
      <div id="clip-frame">
        <div id="clip">
          <div id="surface"></div>
          <div id="detail"></div>
        </div>
      </div>
    </div>
  `);
  const { window } = dom;
  const { document } = window;
  Object.assign(globalThis, {
    window,
    document,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    getComputedStyle: window.getComputedStyle.bind(window),
    CSS: { supports: () => clipSupported }
  });
  window.matchMedia = () => ({ matches: reduced });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1200 });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 800 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
  Object.defineProperty(document, 'timeline', { configurable: true, value: { currentTime: 1000 } });

  const backLayer = document.querySelector('.library-back-layer');
  const card = document.querySelector('#card');
  const layer = document.querySelector('#layer');
  const scrim = document.querySelector('#scrim');
  const clipFrame = document.querySelector('#clip-frame');
  const clip = document.querySelector('#clip');
  const surface = document.querySelector('#surface');
  const detail = document.querySelector('#detail');

  card.getBoundingClientRect = () => ({ left: 280, right: 440, top: 160, bottom: 390, width: 160, height: 230 });
  layer.getBoundingClientRect = () => ({ left: 0, right: 1200, top: 0, bottom: 800, width: 1200, height: 800 });

  const effects = [];
  function animate(keyframes, options) {
    const animation = new window.EventTarget();
    const completion = Promise.withResolvers();
    Object.assign(animation, {
      targetElement: this,
      keyframes,
      options,
      currentTime: 0,
      playbackRate: 1,
      startTime: 0,
      finished: completion.promise,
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

  for (const el of [backLayer, scrim, clipFrame, clip, surface, detail]) {
    el.animate = animate;
  }

  return {
    window,
    document,
    backLayer,
    card,
    layer,
    scrim,
    clipFrame,
    clip,
    surface,
    detail,
    effects,
    animate,
    cleanup() { window.close(); }
  };
}

test('measureDetailAnchor 以全视口为坐标系裁切卡片锚点，屏外卡片返回 null', () => {
  const ctx = setupDom();
  try {
    assert.deepEqual(measureDetailAnchor(ctx.card), {
      inset: '160px 760px 410px 280px',
      radius: '16px',
      clipPath: 'inset(160px 760px 410px 280px round 16px)'
    });

    ctx.card.getBoundingClientRect = () => ({ left: -20, right: 160, top: 100, bottom: 320, width: 180, height: 220 });
    assert.equal(measureDetailAnchor(ctx.card)?.clipPath, 'inset(100px 1040px 480px 0px round 16px)');

    ctx.card.getBoundingClientRect = () => ({ left: 280, right: 440, top: -260, bottom: -20, width: 160, height: 240 });
    assert.equal(measureDetailAnchor(ctx.card), null);
    assert.equal(measureDetailAnchor(null), null);
  } finally {
    ctx.cleanup();
  }
});

test('resolveDetailBackLayer 跳过 lowPower、嵌套详情、阅读器底图与自定义背景', () => {
  const ctx = setupDom();
  try {
    assert.equal(resolveDetailBackLayer(ctx.card, false, false), ctx.backLayer);
    assert.equal(resolveDetailBackLayer(ctx.card, true, false), null);
    assert.equal(resolveDetailBackLayer(ctx.card, false, true), null);

    ctx.backLayer.classList.add('is-under-reader');
    assert.equal(resolveDetailBackLayer(ctx.card, false, false), null);
    ctx.backLayer.classList.remove('is-under-reader');

    const bg = ctx.document.createElement('div');
    bg.className = 'custom-background';
    ctx.backLayer.append(bg);
    assert.equal(resolveDetailBackLayer(ctx.card, false, false), null);
  } finally {
    ctx.cleanup();
  }
});

test('createDetailTransition 打开采用正向缓出与原地微浮并支持同步 startTime，关闭支持预见式返回', async () => {
  const ctx = setupDom();
  try {
    const anchor = measureDetailAnchor(ctx.card);
    let interrupted = 0;
    const opening = createDetailTransition({
      clip: ctx.clip,
      clipFrame: ctx.clipFrame,
      scrim: ctx.scrim,
      surface: ctx.surface,
      detail: ctx.detail,
      backLayer: ctx.backLayer,
      anchor,
      initialProgress: 1,
      onInterrupted: () => { interrupted++; },
      opening: true,
      lowPower: false
    });
    assert.equal(opening.isFallback, false);
    // 跳过全屏 clipFrame drop-shadow 与 backLayer 缩放，保持纯合成层动画
    assert.equal(ctx.effects.length, 4);
    assert.equal(ctx.effects[0].keyframes[0].clipPath, anchor.clipPath);
    assert.equal(ctx.effects[0].keyframes[0].easing, DETAIL_OPEN_EASE);
    assert.equal(ctx.effects[0].keyframes[1].clipPath, 'inset(0px 0px 0px 0px round 0px)');
    assert.equal(ctx.effects[1].keyframes[1].offset, 0.28);
    assert.equal(ctx.effects[2].keyframes[0].transform, 'translate3d(0px, 14px, 0px)');
    assert.equal(ctx.effects[2].keyframes[1].offset, 0.08);
    assert.equal(ctx.effects[2].keyframes[2].offset, 0.62);
    assert.equal(ctx.effects[2].keyframes[2].transform, 'translate3d(0px, 0px, 0px)');

    let opened = 0;
    opening.playTo(0, () => { opened++; }, undefined, 1234);
    assert.ok(ctx.effects.every(anim => anim.playbackRate > 0));
    assert.ok(ctx.effects.every(anim => anim.startTime === 1234));
    assert.ok(Math.abs(1000 / ctx.effects[0].playbackRate - DETAIL_OPEN_DURATION) < 0.01);
    ctx.effects.forEach(anim => anim.finish());
    await new Promise(queueMicrotask);
    assert.equal(opened, 1);
    opening.destroy();

    ctx.effects.length = 0;
    const closing = createDetailTransition({
      clip: ctx.clip,
      clipFrame: ctx.clipFrame,
      scrim: ctx.scrim,
      surface: ctx.surface,
      detail: ctx.detail,
      backLayer: ctx.backLayer,
      anchor,
      initialProgress: 0,
      onInterrupted: () => { interrupted++; },
      opening: false,
      lowPower: true
    });
    assert.equal(ctx.effects.length, 4);
    assert.equal(ctx.effects[0].keyframes[0].easing, DETAIL_CLOSE_EASE);
    assert.equal(ctx.effects[1].keyframes[1].offset, 0.62);
    assert.equal(ctx.effects[1].keyframes[1].opacity, 1);
    assert.equal(ctx.effects[2].keyframes[2].offset, 0.4);
    assert.equal(ctx.effects[2].keyframes[2].opacity, 0);

    // 预见式返回拖动 seek → cancel 回弹 → 提交关闭
    assert.equal(closing.pause(), 0);
    closing.seek(0.25);
    assert.equal(ctx.effects[0].currentTime, 250);
    closing.playTo(0, () => {});
    assert.ok(ctx.effects.every(anim => anim.playbackRate < 0));
    closing.pause();
    closing.seek(0.2);
    let closed = 0;
    closing.playTo(1, () => { closed++; });
    assert.ok(Math.abs(800 / ctx.effects[0].playbackRate - 0.8 * DETAIL_CLOSE_DURATION) < 0.01);
    ctx.effects.forEach(anim => anim.finish());
    await new Promise(queueMicrotask);
    assert.equal(closed, 1);
    closing.destroy();
    assert.equal(interrupted, 0);
  } finally {
    ctx.cleanup();
  }
});

test('createDetailFallbackTransition 与 isHeroCoverVisible 支持滚动后轻缩淡出', async () => {
  const ctx = setupDom();
  try {
    const heroCover = ctx.document.createElement('div');
    ctx.detail.append(heroCover);
    heroCover.getBoundingClientRect = () => ({ left: 280, right: 440, top: -220, bottom: -10, width: 160, height: 210 });
    assert.equal(isHeroCoverVisible(heroCover), false);

    heroCover.getBoundingClientRect = () => ({ left: 280, right: 440, top: 80, bottom: 290, width: 160, height: 210 });
    assert.equal(isHeroCoverVisible(heroCover), true);

    const fallback = createDetailFallbackTransition({
      clip: ctx.clip,
      scrim: ctx.scrim,
      backLayer: ctx.backLayer,
      initialProgress: 0,
      onInterrupted: () => {},
      lowPower: false
    });
    assert.equal(fallback.isFallback, true);
    assert.equal(ctx.clip.style.transformOrigin, 'center center');
    assert.equal(ctx.effects.length, 2);
    assert.equal(ctx.effects[0].keyframes[0].transform, 'scale(1)');
    assert.equal(ctx.effects[0].keyframes[1].transform, 'scale(0.97)');
    assert.equal(ctx.effects[0].keyframes[1].opacity, 0);

    let done = 0;
    fallback.playTo(1, () => { done++; });
    assert.ok(Math.abs(1000 / ctx.effects[0].playbackRate - DETAIL_FALLBACK_CLOSE_DURATION) < 0.01);
    ctx.effects.forEach(anim => anim.finish());
    await new Promise(queueMicrotask);
    assert.equal(done, 1);
    fallback.destroy();
    assert.equal(ctx.clip.style.transformOrigin, '');
  } finally {
    ctx.cleanup();
  }
});

test('playSharedCoverFlight 支持静态阴影层淡入淡出、暂停同步起跑，并在 lowPower 下按传入曲线采样', async () => {
  const ctx = setupDom();
  try {
    const source = ctx.document.createElement('div');
    const target = ctx.document.createElement('div');
    source.style.borderTopLeftRadius = '14px';
    target.style.borderTopLeftRadius = '18px';
    source.animate = ctx.animate;
    target.animate = ctx.animate;
    ctx.document.body.append(source, target);

    const createElementOrig = ctx.document.createElement.bind(ctx.document);
    ctx.document.createElement = tag => {
      const el = createElementOrig(tag);
      el.animate = ctx.animate;
      const cloneOrig = el.cloneNode.bind(el);
      el.cloneNode = deep => {
        const cloned = cloneOrig(deep);
        cloned.animate = ctx.animate;
        return cloned;
      };
      return el;
    };
    const origSourceClone = source.cloneNode.bind(source);
    source.cloneNode = deep => {
      const cloned = origSourceClone(deep);
      cloned.animate = ctx.animate;
      return cloned;
    };
    const origTargetClone = target.cloneNode.bind(target);
    target.cloneNode = deep => {
      const cloned = origTargetClone(deep);
      cloned.animate = ctx.animate;
      return cloned;
    };

    const fromRect = new ctx.window.DOMRect(280, 160, 140, 206);
    const toRect = new ctx.window.DOMRect(320, 96, 175, 258);

    // 桌面端：使用静态阴影层做 opacity 淡入，支持 paused + play(syncStart) 与容器同帧起跑
    const desktopFlight = playSharedCoverFlight({
      source,
      target,
      layer: ctx.layer,
      fromRect,
      toRect,
      duration: DETAIL_OPEN_DURATION,
      easing: DETAIL_OPEN_EASE,
      shadowBox: DETAIL_COVER_SHADOW_DESKTOP,
      shadowOpacityFrom: 0,
      shadowOpacityTo: 1,
      placeholder: 'source',
      paused: true,
      lowPower: false
    });
    assert.ok(desktopFlight);
    assert.equal(source.classList.contains('is-flight-slot'), true);
    assert.equal(source.style.opacity, '');
    assert.equal(target.style.opacity, '0');
    assert.ok(ctx.effects.every(anim => anim.paused === true));
    const shadowOpacityAnim = ctx.effects.find(anim => anim.targetElement.className === 'book-detail-flying-shadow');
    assert.ok(shadowOpacityAnim);
    assert.equal(shadowOpacityAnim.targetElement.style.boxShadow, DETAIL_COVER_SHADOW_DESKTOP);
    assert.equal(shadowOpacityAnim.keyframes[0].opacity, 0);
    assert.equal(shadowOpacityAnim.keyframes[1].opacity, 1);

    desktopFlight.play(2048);
    assert.ok(ctx.effects.every(anim => anim.paused === false && anim.startTime === 2048));
    desktopFlight.cancel();
    assert.equal(source.classList.contains('is-flight-slot'), false);
    assert.equal(target.style.opacity, '');

    // lowPower 非等比封面按 DETAIL_CLOSE_EASE 采样，目标端占位槽正常恢复
    ctx.effects.length = 0;
    const skewedTo = new ctx.window.DOMRect(320, 96, 220, 220);
    const androidFlight = playSharedCoverFlight({
      source,
      target,
      layer: ctx.layer,
      fromRect,
      toRect: skewedTo,
      duration: DETAIL_CLOSE_DURATION,
      easing: DETAIL_CLOSE_EASE,
      shadowFrom: DETAIL_COVER_SHADOW_ANDROID,
      shadowTo: DETAIL_COVER_SHADOW_ANDROID_ZERO,
      placeholder: 'target',
      lowPower: true
    });
    assert.ok(androidFlight);
    assert.equal(target.classList.contains('is-flight-slot'), true);
    assert.equal(source.style.opacity, '0');
    const sampledMovement = ctx.effects.find(anim => anim.targetElement.className === 'book-detail-flying-cover');
    assert.ok(sampledMovement);
    assert.equal(sampledMovement.keyframes.length, 17);
    assert.equal(sampledMovement.options.easing, 'linear');

    // 预见式返回拖动 seek → 反向回弹 playTo(0) → 提交收尾 playTo(1)
    androidFlight.seek(0.25);
    assert.ok(ctx.effects.every(anim => anim.paused === true));
    assert.ok(Math.abs(sampledMovement.currentTime - 0.25 * DETAIL_CLOSE_DURATION) < 0.01);
    androidFlight.playTo(0, 180, 3000);
    assert.ok(ctx.effects.every(anim => anim.paused === false && anim.playbackRate < 0));
    androidFlight.seek(0.2);
    androidFlight.playTo(1, 260, 4000);
    assert.ok(ctx.effects.every(anim => anim.paused === false && anim.playbackRate > 0));
    assert.ok(Math.abs((0.8 * DETAIL_CLOSE_DURATION) / sampledMovement.playbackRate - 260) < 0.01);

    androidFlight.cancel();
    assert.equal(target.classList.contains('is-flight-slot'), false);
    assert.equal(source.style.opacity, '');
  } finally {
    ctx.cleanup();
  }
});

test('详情页过渡使用预采样弹簧 linear()，支持后景叠层封面时间轴同步与旧端贝塞尔降级', () => {
  assert.ok(DETAIL_OPEN_EASE.startsWith('linear('));
  assert.ok(DETAIL_CLOSE_EASE.startsWith('linear('));

  const ctx = setupDom();
  try {
    const anchor = measureDetailAnchor(ctx.card);
    const ghost1 = ctx.document.createElement('div');
    const ghost2 = ctx.document.createElement('div');
    ghost1.animate = ctx.animate;
    ghost2.animate = ctx.animate;

    const opening = createDetailTransition({
      clip: ctx.clip,
      scrim: ctx.scrim,
      surface: ctx.surface,
      detail: ctx.detail,
      ghosts: [ghost1, ghost2],
      anchor,
      initialProgress: 1,
      onInterrupted: () => {},
      opening: true
    });
    assert.equal(ctx.effects.length, 6);
    assert.equal(ctx.effects[4].targetElement, ghost1);
    assert.equal(ctx.effects[5].targetElement, ghost2);
    assert.equal(ctx.effects[4].keyframes[1].easing, DETAIL_OPEN_EASE);
    opening.playTo(0, () => {}, undefined, 5000);
    assert.ok(ctx.effects.every(anim => anim.startTime === 5000));
    opening.destroy();

    // 不支持 CSS linear() 时自动降级到贝塞尔曲线
    ctx.effects.length = 0;
    globalThis.CSS = {
      supports: (prop, value) => prop === 'clip-path' || (prop === 'animation-timing-function' && !String(value).startsWith('linear('))
    };
    const fallbackOpen = createDetailTransition({
      clip: ctx.clip,
      scrim: ctx.scrim,
      surface: ctx.surface,
      detail: ctx.detail,
      anchor,
      initialProgress: 1,
      onInterrupted: () => {},
      opening: true
    });
    assert.equal(ctx.effects[0].keyframes[0].easing, DETAIL_OPEN_EASE_FALLBACK);
    fallbackOpen.destroy();

    ctx.effects.length = 0;
    const fallbackClose = createDetailTransition({
      clip: ctx.clip,
      scrim: ctx.scrim,
      surface: ctx.surface,
      detail: ctx.detail,
      anchor,
      initialProgress: 0,
      onInterrupted: () => {},
      opening: false
    });
    assert.equal(ctx.effects[0].keyframes[0].easing, DETAIL_CLOSE_EASE_FALLBACK);
    fallbackClose.destroy();
  } finally {
    ctx.cleanup();
  }
});

test('紧凑列表锚点关闭时提前淡出底板与阴影，无封面目标支持落地淡出交接', () => {
  const ctx = setupDom();
  try {
    const compactCover = ctx.document.createElement('div');
    compactCover.style.borderTopLeftRadius = '7px';
    compactCover.getBoundingClientRect = () => ({ left: 660, right: 696, top: 420, bottom: 468, width: 36, height: 48 });
    assert.equal(isCompactDetailAnchor(compactCover), true);
    assert.equal(isCompactDetailAnchor(ctx.card), false);
    assert.equal(isCompactDetailAnchor(null), false);

    const anchor = measureDetailAnchor(compactCover);
    assert.ok(anchor);
    const closing = createDetailTransition({
      clip: ctx.clip,
      scrim: ctx.scrim,
      surface: ctx.surface,
      detail: ctx.detail,
      anchor,
      initialProgress: 0,
      onInterrupted: () => {},
      opening: false,
      compactAnchor: true
    });
    assert.ok(closing);
    assert.equal(ctx.effects[1].keyframes[2].offset, 0.52);
    assert.equal(ctx.effects[1].keyframes[2].opacity, 0);
    assert.equal(ctx.effects[2].keyframes[1].offset, 0.28);
    assert.equal(ctx.effects[2].keyframes[1].opacity, 0);
    closing.destroy();

    ctx.effects.length = 0;
    const source = ctx.document.createElement('div');
    const createElementOrig = ctx.document.createElement.bind(ctx.document);
    ctx.document.createElement = tag => {
      const el = createElementOrig(tag);
      el.animate = ctx.animate;
      const cloneOrig = el.cloneNode.bind(el);
      el.cloneNode = deep => {
        const cloned = cloneOrig(deep);
        cloned.animate = ctx.animate;
        return cloned;
      };
      return el;
    };
    const origSourceClone = source.cloneNode.bind(source);
    source.cloneNode = deep => {
      const cloned = origSourceClone(deep);
      cloned.animate = ctx.animate;
      return cloned;
    };
    source.animate = ctx.animate;
    compactCover.animate = ctx.animate;
    ctx.document.body.append(source, compactCover);

    const flight = playSharedCoverFlight({
      source,
      target: compactCover,
      layer: ctx.layer,
      cloneElement: source,
      fromRect: new ctx.window.DOMRect(280, 120, 175, 258),
      toRect: new ctx.window.DOMRect(660, 420, 36, 48),
      duration: DETAIL_CLOSE_DURATION,
      easing: DETAIL_CLOSE_EASE,
      shadowBox: DETAIL_COVER_SHADOW_DESKTOP,
      shadowOpacityFrom: 1,
      shadowOpacityTo: 0,
      shadowFadeEnd: 0.45,
      fadeOutOnLand: true,
      lowPower: false
    });
    assert.ok(flight);
    assert.equal(compactCover.classList.contains('is-flight-slot'), false);
    assert.equal(compactCover.style.opacity, '');

    const shadowAnim = ctx.effects.find(anim => anim.targetElement.className === 'book-detail-flying-shadow');
    assert.ok(shadowAnim);
    assert.equal(shadowAnim.keyframes[1].offset, 0.45);
    assert.equal(shadowAnim.keyframes[1].opacity, 0);

    const landFadeAnim = ctx.effects.find(
      anim => anim.targetElement.className === 'book-detail-flying-cover' && anim.keyframes.some(k => k.opacity === 0)
    );
    assert.ok(landFadeAnim);
    assert.equal(landFadeAnim.keyframes[1].offset, 0.52);
    assert.equal(landFadeAnim.keyframes[2].opacity, 0);

    flight.cancel();
  } finally {
    ctx.cleanup();
  }
});
