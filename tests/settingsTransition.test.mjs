import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  PREDICTIVE_BACK_PREVIEW_CAP,
  SETTINGS_CLOSE_DURATION,
  SETTINGS_CLOSE_EASE,
  SETTINGS_CLOSE_EASE_FALLBACK,
  SETTINGS_OPEN_DURATION,
  SETTINGS_OPEN_EASE,
  SETTINGS_OPEN_EASE_FALLBACK,
  buildSettingsSurroundClip,
  createSettingsTransition,
  measureSettingsTransition,
  scalePredictiveBackProgress
} from '../src/composables/useSettingsTransition.ts';
import { readSettingsSection } from '../src/services/settingsSectionHistory.ts';

function fixture(run, { reduced = false, clipSupported = true, linearSupported = true } = {}) {
  const { window } = new JSDOM('<main data-app-scroll><div id="page"><article style="border-top-left-radius: 28px"></article></div></main>');
  const { document } = window;
  Object.assign(globalThis, {
    window, document, getComputedStyle: window.getComputedStyle,
    CSS: {
      supports: (prop) => (prop === 'animation-timing-function' ? linearSupported : clipSupported)
    }
  });
  window.matchMedia = () => ({ matches: reduced });
  Object.defineProperty(document.documentElement, 'clientWidth', { value: 1200 });
  Object.defineProperty(window, 'innerHeight', { value: 800 });
  Object.defineProperty(document, 'timeline', { value: { currentTime: 1000 } });
  const page = document.querySelector('#page');
  const card = page.querySelector('article');
  const column = page.parentElement;
  column.getBoundingClientRect = () => ({ left: 220, right: 1200 });
  card.getBoundingClientRect = () => ({ left: 240, right: 620, top: 200, bottom: 560 });

  const effects = [];
  function animate(keyframes, options) {
    const animation = new EventTarget();
    const completion = Promise.withResolvers();
    Object.assign(animation, {
      keyframes, options, currentTime: 0, playbackRate: 1, finished: completion.promise,
      pause: () => { animation.paused = true; },
      play: () => { animation.paused = false; },
      finish: () => completion.resolve(),
      cancel() {
        animation.dispatchEvent(new Event('cancel'));
        completion.reject(new Error('cancelled'));
      }
    });
    completion.promise.catch(() => {});
    effects.push(animation);
    return animation;
  }

  const [clip, surface, content] = Array.from({ length: 3 }, () => Object.assign(document.createElement('div'), { animate }));
  let interrupted = 0;
  const setup = (progress, opening, timing) => createSettingsTransition(clip, surface, content, measureSettingsTransition(page, card).anchor, progress, () => { interrupted++; }, opening, timing);
  return Promise.resolve(run({ page, card, clip, effects, setup, interrupted: () => interrupted })).finally(() => window.close());
}

test('卡片落点相对于全视口全展开裁切，屏外入口没有可动画的区域', () => fixture(({ page, card }) => {
  assert.deepEqual(measureSettingsTransition(page, card), {
    insets: { left: '0px', right: '0px' },
    anchor: {
      inset: '200px 580px 240px 240px', radius: '28px',
      clipPath: 'inset(200px 580px 240px 240px round 28px)',
      transform: 'translate3d(240px, 200px, 0px)'
    }
  });
  card.getBoundingClientRect = () => ({ left: -40, right: 620, top: -180, bottom: 50 });
  assert.equal(measureSettingsTransition(page, card).anchor.clipPath, 'inset(0px 580px 750px 0px round 28px)');
  card.getBoundingClientRect = () => ({ left: 240, right: 620, top: -180, bottom: -10 });
  assert.equal(measureSettingsTransition(page, card).anchor, null);
}));

test('打开时使用临界阻尼物理弹簧 linear() 曲线展开并先以实色表面盖住入口', () => fixture(({ setup, clip, effects }) => {
  const transition = setup(1, true);
  assert.ok(!clip.classList.contains('is-morphing'));
  assert.ok(effects.every(animation => animation.options.fill === 'both' && animation.currentTime === 0));
  assert.equal(effects[0].keyframes[0].clipPath, 'inset(200px 580px 240px 240px round 28px)');
  assert.equal(effects[0].keyframes[0].easing, SETTINGS_OPEN_EASE);
  assert.ok(SETTINGS_OPEN_EASE.startsWith('linear('));
  assert.equal(effects[3].keyframes[0].easing, SETTINGS_OPEN_EASE);
  assert.deepEqual(effects[0].keyframes.slice(1), [
    { clipPath: 'inset(0px 0px 0px 0px round 0px)', offset: 0.94 },
    { clipPath: 'inset(0px 0px 0px 0px round 0px)', offset: 1 }
  ]);
  assert.deepEqual(effects[1].keyframes, [
    { opacity: 0, offset: 0 }, { opacity: 1, offset: 0.35 }, { opacity: 1, offset: 1 }
  ]);
  assert.deepEqual(effects[2].keyframes, [
    { opacity: 0, visibility: 'hidden', offset: 0 }, { opacity: 0, visibility: 'hidden', offset: 0.35 },
    { opacity: 1, visibility: 'visible', offset: 0.82 }, { opacity: 1, visibility: 'visible', offset: 1 }
  ]);
  transition.playTo(0, () => {});
  assert.ok(effects.every(animation => animation.playbackRate > 0));
  assert.ok(Math.abs(1000 / effects[0].playbackRate - SETTINGS_OPEN_DURATION) < 0.01);
  transition.seek(0.75);
  assert.ok(effects.every(animation => animation.currentTime === 250));
  assert.equal(transition.pause(), 0.75);
  transition.destroy();
}));

test('关闭使用临界阻尼物理弹簧曲线分段淡出真实详情和表面，反向播放使用同一组关键帧', () => fixture(async ({ setup, clip, effects, interrupted }) => {
  const transition = setup(1);
  assert.ok(clip.classList.contains('is-morphing'));
  assert.equal(effects.length, 4);
  assert.equal(effects[0].keyframes[0].easing, SETTINGS_CLOSE_EASE);
  assert.ok(SETTINGS_CLOSE_EASE.startsWith('linear('));
  assert.equal(effects[3].keyframes[1].easing, SETTINGS_CLOSE_EASE);
  assert.ok(effects.every(animation => animation.paused && animation.currentTime === 1000));
  assert.deepEqual(effects[2].keyframes, [
    { opacity: 1, offset: 0 }, { opacity: 1, offset: 0.04 },
    { opacity: 0.3, offset: 0.3 }, { opacity: 0, offset: 0.35 }, { opacity: 0, offset: 1 }
  ]);
  assert.deepEqual(effects[1].keyframes, [
    { opacity: 1, offset: 0 }, { opacity: 1, offset: 0.32 }, { opacity: 0.52, offset: 0.365 },
    { opacity: 0, offset: 0.8 }, { opacity: 0, offset: 1 }
  ]);
  let finished = 0;
  transition.playTo(0, () => { finished++; });
  assert.ok(effects.every(animation => animation.playbackRate < 0));
  assert.ok(Math.abs(-1000 / effects[0].playbackRate - SETTINGS_OPEN_DURATION) < 0.01);
  transition.pause();
  transition.seek(0);
  transition.playTo(1, () => { finished++; });
  assert.ok(Math.abs(1000 / effects[0].playbackRate - SETTINGS_CLOSE_DURATION) < 0.01);
  transition.pause();
  transition.seek(0.42);
  assert.ok(effects.every(animation => animation.paused && animation.currentTime === 420));
  transition.playTo(1, () => { finished++; }, 250);
  assert.ok(effects.every(animation => Math.abs((1000 - animation.currentTime) / animation.playbackRate - 250) < 0.01));
  effects.forEach(animation => animation.finish());
  await new Promise(queueMicrotask);
  assert.equal(finished, 1);
  transition.destroy();
  assert.ok(!clip.classList.contains('is-morphing'));
  assert.equal(interrupted(), 0);
}));

test('旧 WebView 不支持 CSS linear() 时自动降级回贝塞尔缓动', () => fixture(({ setup, effects }) => {
  const openTransition = setup(1, true);
  assert.equal(effects[0].keyframes[0].easing, SETTINGS_OPEN_EASE_FALLBACK);
  assert.equal(effects[3].keyframes[0].easing, SETTINGS_OPEN_EASE_FALLBACK);
  openTransition.destroy();

  const closeTransition = setup(0, false);
  assert.equal(effects[4].keyframes[0].easing, SETTINGS_CLOSE_EASE_FALLBACK);
  assert.equal(effects[7].keyframes[1].easing, SETTINGS_CLOSE_EASE_FALLBACK);
  closeTransition.destroy();
}, { linearSupported: false }));

test('运行中取消和动画初始化失败都能释放转场', () => fixture(async ({ setup, effects, clip, interrupted }) => {
  const transition = setup(0);
  transition.playTo(1, () => assert.fail('已取消动画不能提交结束回调'));
  effects[0].cancel();
  assert.ok(interrupted() >= 1);
  transition.destroy();
  clip.animate = () => { throw new Error('unsupported'); };
  assert.equal(setup(0), null);
}));

test('减少动态效果或 WebView 无裁切支持时直接落地', async () => {
  await fixture(({ setup, effects }) => {
    assert.equal(setup(0), null);
    assert.equal(effects.length, 0);
  }, { reduced: true });
  await fixture(({ setup, effects }) => {
    assert.equal(setup(0), null);
    assert.equal(effects.length, 0);
  }, { clipSupported: false });
});

test('只从 HOMURA 设置详情历史条目读取已知页面', () => {
  assert.equal(readSettingsSection({ homuraSettings: true, subPage: 'storage' }), 'storage');
  assert.equal(readSettingsSection({ homuraSettings: true, subPage: 'tts' }), 'tts');
  for (const state of [null, {}, { subPage: 'storage' }, { homuraSettings: true, subPage: 'toString' },
    { homuraSettings: true, subPage: 'unknown' }, { homuraSettings: true, subPage: 1 }]) {
    assert.equal(readSettingsSection(state), null);
  }
});

test('预见式返回拖动预览限制在可见收缩区间并保留提交收尾行程', () => {
  assert.equal(scalePredictiveBackProgress(0), 0);
  assert.equal(scalePredictiveBackProgress(0.5), PREDICTIVE_BACK_PREVIEW_CAP * 0.5);
  assert.equal(scalePredictiveBackProgress(1), PREDICTIVE_BACK_PREVIEW_CAP);
  assert.equal(scalePredictiveBackProgress(-0.4), 0);
  assert.equal(scalePredictiveBackProgress(2.5), PREDICTIVE_BACK_PREVIEW_CAP);
  assert.equal(scalePredictiveBackProgress(0.5, 0.4), 0.4);
});

test('磨砂背景挖空路径根据卡片 inset 生成 evenodd 反向裁切并在销毁时清理', () => fixture(({ setup, clip }) => {
  assert.equal(
    buildSettingsSurroundClip('200px 580px 240px 240px'),
    'polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 200px, 240px 200px, 240px calc(100% - 240px), calc(100% - 580px) calc(100% - 240px), calc(100% - 580px) 200px, 240px 200px, 0 200px)'
  );
  assert.equal(buildSettingsSurroundClip('200px 580px'), '');
  const transition = setup(0);
  assert.equal(
    clip.style.getPropertyValue('--settings-anchor-surround-clip'),
    'polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 200px, 240px 200px, 240px calc(100% - 240px), calc(100% - 580px) calc(100% - 240px), calc(100% - 580px) 200px, 240px 200px, 0 200px)'
  );
  transition.destroy();
  assert.equal(clip.style.getPropertyValue('--settings-anchor-surround-clip'), '');
}));

test('磨砂玻璃模式下二级设置页全程保持磨砂样式，不受 is-settled 门控', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../src/assets/styles/base.css', import.meta.url), 'utf8');
  assert.ok(!css.includes('.settings-transition-layer.is-settled'), '不应再用 .is-settled 门控二级页磨砂样式');
  assert.match(css, /html\[data-surface-material="frosted"\]\s+\.settings-transition-layer\s+\.settings-back-button/);
  assert.match(css, /html\[data-surface-material="frosted"\]\s+\.settings-transition-layer\s+:is\([\s\S]*?\.settings-list[\s\S]*?\)\s*\{\s*background:\s*var\(--md-glass-surface\)/);
});

test('支持注入独立弹簧曲线与时长（用于阅读器关书与设置页解耦）', () => fixture(({ setup, effects }) => {
  const customOpenEase = 'linear(0, 0.5, 1)';
  const customCloseEase = 'linear(0, 0.7, 1)';
  const transition = setup(0, false, {
    openDuration: 534,
    closeDuration: 412,
    openEase: customOpenEase,
    closeEase: customCloseEase
  });
  assert.equal(effects[0].keyframes[0].easing, customCloseEase);
  assert.equal(effects[3].keyframes[1].easing, customCloseEase);
  transition.playTo(1, () => {});
  assert.ok(Math.abs(1000 / effects[0].playbackRate - 412) < 0.01);
  transition.pause();
  transition.seek(1);
  transition.playTo(0, () => {});
  assert.ok(Math.abs(-1000 / effects[0].playbackRate - 534) < 0.01);
  transition.destroy();
}));
