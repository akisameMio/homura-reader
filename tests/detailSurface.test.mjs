import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTick, ref, shallowRef } from 'vue';
import { JSDOM } from 'jsdom';

const { useDetailSurface } = await import('../src/composables/useDetailSurface.ts');

function setupSurface(overrides = {}) {
  const dom = new JSDOM(`
    <div id="layer">
      <div id="scrim"></div>
      <div id="clip-frame">
        <div id="clip">
          <div id="surface"></div>
          <div id="page">
            <div id="hero"><img></div>
            <button id="back"></button>
          </div>
        </div>
      </div>
    </div>
    <button id="trigger"><div id="card"><img></div></button>
  `, { url: 'http://localhost/' });

  const { window } = dom;
  const { document } = window;
  const rafQueue = [];
  window.requestAnimationFrame = cb => {
    const id = rafQueue.length + 1;
    rafQueue.push({ id, cb });
    return id;
  };
  window.cancelAnimationFrame = id => {
    const idx = rafQueue.findIndex(item => item.id === id);
    if (idx !== -1) rafQueue.splice(idx, 1);
  };
  Object.defineProperty(document, 'timeline', { configurable: true, value: { currentTime: 500 } });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1200 });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 800 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

  const previousGlobals = {};
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node']) {
    previousGlobals[key] = globalThis[key];
  }
  Object.assign(globalThis, {
    window,
    document,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node
  });

  const makeRect = () => ({ left: 100, top: 100, right: 260, bottom: 320, width: 160, height: 220 });
  const card = document.querySelector('#card');
  const trigger = document.querySelector('#trigger');
  const hero = document.querySelector('#hero');
  const back = document.querySelector('#back');
  card.getBoundingClientRect = makeRect;
  hero.getBoundingClientRect = makeRect;

  let focused = null;
  back.focus = () => { focused = 'back'; };
  trigger.focus = () => { focused = 'trigger'; };

  let activeId = null;
  const events = [];
  const transitions = [];
  const flights = [];
  const retained = [];
  let backCalls = 0;

  const originalBack = window.history.back.bind(window.history);
  window.history.back = () => {
    backCalls++;
    if (overrides.onHistoryBack) overrides.onHistoryBack(window);
  };

  function makeFakeTransition(opts) {
    const state = {
      opts,
      position: opts.initialProgress,
      destroyed: false,
      isFallback: false,
      playCalls: [],
      seekCalls: [],
      pauseCalls: 0,
      pause() {
        state.pauseCalls++;
        return state.position;
      },
      seek(pos) {
        state.position = pos;
        state.seekCalls.push(pos);
      },
      playTo(target, done, settleDuration, startTime) {
        state.playCalls.push({ target, settleDuration, startTime, done });
      },
      destroy() {
        state.destroyed = true;
      }
    };
    transitions.push(state);
    return state;
  }

  function makeFakeFlight(opts) {
    const completion = Promise.withResolvers();
    const state = {
      opts,
      cancelled: false,
      seekCalls: [],
      playCalls: [],
      playToCalls: [],
      finished: completion.promise,
      play(startTime) {
        state.playCalls.push(startTime);
      },
      playTo(target, duration, startTime) {
        state.playToCalls.push({ target, duration, startTime });
      },
      seek(pos) {
        state.seekCalls.push(pos);
      },
      finish() {
        completion.resolve();
      },
      cancel() {
        state.cancelled = true;
        completion.resolve();
      }
    };
    flights.push(state);
    return state;
  }

  const refs = {
    layerEl: shallowRef(document.querySelector('#layer')),
    scrimEl: shallowRef(document.querySelector('#scrim')),
    clipFrameEl: shallowRef(document.querySelector('#clip-frame')),
    clipEl: shallowRef(document.querySelector('#clip')),
    surfaceEl: shallowRef(document.querySelector('#surface')),
    pageEl: shallowRef(document.querySelector('#page')),
    heroCoverEl: shallowRef(hero),
    backEl: shallowRef(back)
  };

  const surface = useDetailSurface({
    refs,
    historyKey: overrides.historyKey ?? 'homuraBookDetail',
    scrollLockClass: overrides.scrollLockClass ?? 'book-detail-scroll-locked',
    isCompact: ref(false),
    isBlocked: () => false,
    isBusy: () => false,
    isActive: () => !!activeId,
    getActiveId: () => activeId,
    getCoverUrl: () => 'blob:cover-1',
    hasParentNavigation: overrides.hasParentNavigation,
    onDetailChange: open => events.push(['detail-change', open]),
    onBeforeEnter: id => {
      activeId = id;
      events.push(['before-enter', id]);
    },
    onBeforeDismissBack: overrides.onBeforeDismissBack,
    onBeforeClose: () => events.push(['before-close']),
    onClosed: () => {
      activeId = null;
      events.push(['closed']);
    },
    onHistoryRestore: id => {
      if (overrides.onHistoryRestore) {
        overrides.onHistoryRestore(id, surface);
      } else if (activeId) {
        surface.closeToCover();
      }
    },
    ports: {
      createTransition: opts => makeFakeTransition(opts),
      createFallbackTransition: opts => ({ ...makeFakeTransition(opts), isFallback: true }),
      measureAnchor: el => el ? { inset: '100px 940px 480px 100px', radius: '16px', clipPath: 'inset(100px 940px 480px 100px round 16px)' } : null,
      isHeroCoverVisible: () => true,
      isCompactAnchor: () => false,
      resolveBackLayer: () => null,
      playCoverFlight: opts => makeFakeFlight(opts),
      retainCover: url => {
        const entry = { url, released: false };
        retained.push(entry);
        return () => { entry.released = true; };
      },
      scalePredictiveBack: (progress, start) => start + progress * (1 - start),
      isAndroid: () => false,
      backTimeoutMs: overrides.backTimeoutMs ?? 30
    }
  });

  surface.mount();

  return {
    window,
    document,
    card,
    trigger,
    surface,
    events,
    transitions,
    flights,
    retained,
    get activeId() { return activeId; },
    get focused() { return focused; },
    get backCalls() { return backCalls; },
    flushRaf() {
      const pending = rafQueue.splice(0);
      for (const item of pending) item.cb(500);
    },
    cleanup() {
      surface.dispose();
      window.history.back = originalBack;
      window.close();
      for (const [key, val] of Object.entries(previousGlobals)) {
        if (val === undefined) delete globalThis[key];
        else globalThis[key] = val;
      }
    }
  };
}

test('openWithHistory 经 rAF 同步启动容器展开与封面飞行，落定后聚焦返回按钮', async () => {
  const ctx = setupSurface();
  try {
    ctx.surface.openWithHistory('book-1', ctx.card, ctx.trigger);
    assert.equal(ctx.surface.readHistoryId(), 'book-1');
    assert.equal(ctx.surface.preparing.value, true);
    assert.equal(ctx.surface.settled.value, false);
    assert.deepEqual(ctx.events, [['before-enter', 'book-1'], ['detail-change', true]]);

    await nextTick();
    assert.equal(ctx.transitions.length, 1);
    assert.equal(ctx.flights.length, 1);
    assert.equal(ctx.flights[0].opts.paused, true);

    ctx.flushRaf();
    assert.equal(ctx.transitions[0].playCalls[0].target, 0);
    assert.equal(ctx.transitions[0].playCalls[0].startTime, 500);
    assert.equal(ctx.flights[0].playCalls[0], 500);

    ctx.transitions[0].playCalls[0].done();
    assert.equal(ctx.surface.settled.value, true);
    await nextTick();
    assert.equal(ctx.transitions[0].destroyed, true);
    assert.equal(ctx.focused, 'back');
  } finally {
    ctx.cleanup();
  }
});

test('无锚点打开时跳过动画直接落定并聚焦返回按钮', async () => {
  const ctx = setupSurface();
  try {
    ctx.surface.openWithHistory('book-no-anchor', null, ctx.trigger);
    assert.equal(ctx.surface.preparing.value, false);
    assert.equal(ctx.surface.settled.value, true);
    await nextTick();
    assert.equal(ctx.transitions.length, 0);
    assert.equal(ctx.focused, 'back');
  } finally {
    ctx.cleanup();
  }
});

test('dismissBack 先交给内层拦截器，拦截时不触发 history.back', async () => {
  let intercepted = true;
  const ctx = setupSurface({
    onBeforeDismissBack: () => intercepted
  });
  try {
    ctx.surface.openWithHistory('book-1', null, ctx.trigger);
    await nextTick();
    assert.equal(ctx.surface.dismissBack(), true);
    assert.equal(ctx.backCalls, 0);
    assert.equal(ctx.activeId, 'book-1');
  } finally {
    ctx.cleanup();
  }
});

test('dismissBack 超时兜底会清除历史键、关闭详情并恢复触发按钮焦点', async () => {
  const ctx = setupSurface({ backTimeoutMs: 15 });
  try {
    ctx.surface.openWithHistory('book-timeout', null, ctx.trigger);
    await nextTick();
    assert.equal(ctx.surface.readHistoryId(), 'book-timeout');

    assert.equal(ctx.surface.dismissBack(), true);
    assert.equal(ctx.backCalls, 1);

    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(ctx.surface.readHistoryId(), null);
    assert.equal(ctx.transitions.length, 1);
    ctx.transitions[0].playCalls[0].done();
    assert.equal(ctx.activeId, null);
    assert.deepEqual(ctx.events.at(-2), ['closed']);
    assert.deepEqual(ctx.events.at(-1), ['detail-change', false]);
    await nextTick();
    assert.equal(ctx.focused, 'trigger');
  } finally {
    ctx.cleanup();
  }
});

test('leaveDetail 在顶层详情走 history.back 并在关闭后执行 navigate', async () => {
  let navigated = 0;
  const ctx = setupSurface({
    onHistoryBack: win => {
      win.history.replaceState({}, '');
      win.dispatchEvent(new win.PopStateEvent('popstate'));
    }
  });
  try {
    ctx.surface.openWithHistory('book-leave', null, ctx.trigger);
    await nextTick();
    assert.equal(ctx.surface.leaveDetail(() => { navigated++; }), true);
    assert.equal(ctx.backCalls, 1);
    assert.equal(ctx.surface.readHistoryId(), null);
    assert.equal(ctx.transitions.length, 1);
    ctx.transitions[0].playCalls[0].done();
    assert.equal(navigated, 1);
    assert.equal(ctx.activeId, null);
  } finally {
    ctx.cleanup();
  }
});

test('leaveDetail 在嵌套子书库清除历史键并直接关闭执行 navigate，不退回父书库', async () => {
  let navigated = 0;
  const ctx = setupSurface({
    historyKey: 'homuraCollectionDetail',
    scrollLockClass: 'collection-detail-scroll-locked',
    hasParentNavigation: () => true
  });
  try {
    ctx.surface.openWithHistory('child-col', null, ctx.trigger);
    await nextTick();
    assert.equal(ctx.surface.readHistoryId(), 'child-col');

    assert.equal(ctx.surface.leaveDetail(() => { navigated++; }), true);
    assert.equal(ctx.backCalls, 0);
    assert.equal(ctx.surface.readHistoryId(), null);
    ctx.transitions[0].playCalls[0].done();
    assert.equal(navigated, 1);
    assert.equal(ctx.activeId, null);
  } finally {
    ctx.cleanup();
  }
});

test('预见式返回支持 started → progressed → cancelled 回弹以及 invoked 接力关闭', async () => {
  const ctx = setupSurface();
  try {
    ctx.surface.openWithHistory('book-gesture', ctx.card, ctx.trigger);
    await nextTick();
    ctx.flushRaf();
    ctx.transitions[0].playCalls[0].done();
    await nextTick();

    // 取消回弹分支
    ctx.surface.onPredictiveBack({ phase: 'started' });
    assert.equal(ctx.transitions.length, 2);
    assert.equal(ctx.flights.length, 2);
    assert.equal(ctx.surface.heldCover.value, 'blob:cover-1');

    ctx.surface.onPredictiveBack({ phase: 'progressed', progress: 0.4 });
    assert.equal(ctx.transitions[1].seekCalls.at(-1), 0.4);
    assert.equal(ctx.flights[1].seekCalls.at(-1), 0.4);

    ctx.surface.onPredictiveBack({ phase: 'cancelled' });
    const cancelPlay = ctx.transitions[1].playCalls.at(-1);
    assert.equal(cancelPlay.target, 0);
    cancelPlay.done();
    assert.equal(ctx.surface.heldCover.value, null);
    assert.equal(ctx.activeId, 'book-gesture');

    // 重新开始并 invoked 接力关闭
    ctx.surface.onPredictiveBack({ phase: 'started' });
    ctx.surface.onPredictiveBack({ phase: 'progressed', progress: 0.5 });
    ctx.surface.onPredictiveBack({ phase: 'invoked' });
    assert.equal(ctx.backCalls, 1);
    ctx.window.history.replaceState({}, '');
    ctx.window.dispatchEvent(new ctx.window.PopStateEvent('popstate'));
    const closePlay = ctx.transitions[2].playCalls.at(-1);
    assert.equal(closePlay.target, 1);
    assert.equal(ctx.flights[2].playToCalls.at(-1).target, 1);
    closePlay.done();
    assert.equal(ctx.activeId, null);
    assert.equal(ctx.retained.every(entry => entry.released), true);
  } finally {
    ctx.cleanup();
  }
});

test('dispose 清除滚动锁定、停止动画并释放保活封面', async () => {
  const ctx = setupSurface();
  try {
    ctx.surface.openWithHistory('book-dispose', ctx.card, ctx.trigger);
    await nextTick();
    ctx.surface.holdCover();
    // 封面飞行与 holdCover 各保留一次引用
    assert.equal(ctx.retained.length, 2);
    assert.equal(ctx.retained.every(entry => !entry.released), true);

    ctx.surface.dispose();
    assert.equal(ctx.document.documentElement.classList.contains('book-detail-scroll-locked'), false);
    assert.equal(ctx.transitions[0].destroyed, true);
    assert.equal(ctx.flights[0].cancelled, true);
    assert.equal(ctx.retained.every(entry => entry.released), true);
  } finally {
    ctx.cleanup();
  }
});
