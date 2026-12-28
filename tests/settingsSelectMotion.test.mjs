import test from 'node:test';
import assert from 'node:assert/strict';
import { createSettingsSelectMotion } from '../src/services/settingsSelectMotion.ts';

function fixture(run, { contentHeight = 220, bottomBoundary, userAgent } = {}) {
  const names = ['window', 'getComputedStyle', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const previous = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const frames = new Map();
  const listeners = new Set();
  const media = {
    matches: false,
    addEventListener(_event, listener) { listeners.add(listener); },
    removeEventListener(_event, listener) { listeners.delete(listener); }
  };
  let now = 0;
  let sequence = 0;
  let closed = 0;
  const viewport = { width: 1000, height: 600, offsetLeft: 0, offsetTop: 0 };
  const mockWindow = { visualViewport: viewport, matchMedia: () => media };
  if (userAgent !== undefined) mockWindow.navigator = { userAgent };
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: mockWindow },
    getComputedStyle: { configurable: true, value: element => element.style },
    performance: { configurable: true, value: { now: () => now } },
    requestAnimationFrame: { configurable: true, value: callback => { frames.set(++sequence, callback); return sequence; } },
    cancelAnimationFrame: { configurable: true, value: id => frames.delete(id) }
  });
  const element = (properties = {}) => ({
    style: {
      ...properties,
      setProperty(name, value) { this[name] = value; },
      getPropertyValue(name) { return this[name] ?? ''; }
    }
  });
  const bounds = { left: 703.75, top: 212.25, right: 800, bottom: 248.25, width: 96.25, height: 36 };
  const control = {
    ...element({ borderTopRightRadius: '999px', backgroundColor: 'var(--md-surface-high)' }),
    getBoundingClientRect: () => bounds
  };
  const menu = element();
  const classes = new Set();
  const list = {
    ...element(),
    getBoundingClientRect() { return { height: contentHeight }; },
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name)
    }
  };
  const pill = element();
  const options = element();
  const motion = createSettingsSelectMotion({
    control: () => control, menu: () => menu, list: () => list, pill: () => pill,
    options: () => options, bottomBoundary: () => bottomBoundary, onClosed: () => closed++
  });
  const step = ms => {
    now += ms;
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(callback => callback(now));
    assert.ok(frames.size <= 1);
  };
  const setOpen = motion.setOpen;
  try {
    run({ motion, setOpen, control, menu, list, pill, options, viewport, bounds, step, frames, listeners, media, closed: () => closed });
  } finally {
    motion.dispose();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

function edges(menu) {
  const { left, top, width, height } = menu.style;
  return [parseFloat(left), parseFloat(top), parseFloat(left) + parseFloat(width), parseFloat(top) + parseFloat(height)];
}

test('菜单从紧凑 1:1 圆形水珠沿右上角弹性展开，全程纯净卡片底色并无过冲缩回淡出', () => fixture(({ setOpen, control, menu, options, step, frames, closed }) => {
  setOpen(true);
  const seed = edges(menu);
  // 初始为紧凑 1:1 圆形水珠（脱离 96.25px 扁平宽度）
  assert.equal(seed[2] - seed[0], 36);
  assert.equal(seed[3] - seed[1], 36);
  assert.deepEqual(seed.slice(1, 3), [212.25, 800]);
  assert.equal(menu.style.borderRadius, '18px');
  assert.equal(menu.style.backgroundColor, 'var(--md-surface)');

  let maxBottom = seed[3];
  let sawBigCircle = false;
  for (let i = 0; i < 24; i++) {
    step(10);
    const current = edges(menu);
    const w = current[2] - current[0];
    const h = current[3] - current[1];
    const r = parseFloat(menu.style.borderRadius);
    assert.deepEqual(current.slice(1, 3), [212.25, 800]);
    assert.equal(menu.style.backgroundColor, 'var(--md-surface)');
    maxBottom = Math.max(maxBottom, current[3]);
    // 展开前半程保持接近 50% 的大圆水泡
    if (w > 65 && Math.abs(r - Math.min(w, h) / 2) < 1) sawBigCircle = true;
  }
  assert.equal(sawBigCircle, true);
  assert.ok(maxBottom > 432.25 && maxBottom < 440);
  assert.deepEqual(edges(menu), [688, 212.25, 800, 432.25]);
  assert.equal(menu.style.borderRadius, '20px');
  assert.equal(menu.style.opacity, '1');
  assert.equal(menu.style['--settings-select-menu-elevation'], '1');
  assert.equal(control.style.opacity, '0');
  assert.equal(options.style.transform, '');

  setOpen(false);
  let previous = edges(menu);
  let sawMenuFadeOut = false;
  for (let i = 0; i < 21; i++) {
    step(10);
    const current = edges(menu);
    assert.ok(current[0] >= previous[0] && current[3] <= previous[3]);
    assert.deepEqual(current.slice(1, 3), [212.25, 800]);
    if (Number(menu.style.opacity) > 0 && Number(menu.style.opacity) < 1) sawMenuFadeOut = true;
    previous = current;
  }
  assert.equal(sawMenuFadeOut, true);
  step(10);
  assert.equal(menu.style.opacity, '0');
  assert.equal(control.style.opacity, '');
  assert.equal(control.style.transform, '');
  assert.equal(frames.size, 0);
  assert.equal(closed(), 1);
}));

test('展开 150ms 左右文字即完全清晰，收起时列表迅速雾散且原位触发文案提前缩放浮现', () => fixture(({ setOpen, control, options, step }) => {
  setOpen(true);
  assert.equal(options.style.transformOrigin, '100% 0%');
  step(40);
  assert.ok(Number(options.style.opacity) > 0);
  assert.ok(options.style.filter.startsWith('blur('));
  step(110);
  assert.equal(options.style.opacity, '1');
  assert.equal(options.style.filter, 'none');
  step(90);
  assert.equal(options.style.transform, '');

  setOpen(false);
  step(70);
  assert.ok(Number(options.style.opacity) < 0.05);
  step(30);
  // 100ms 时触发文案已在原位开始缩放浮现
  assert.ok(Number(control.style.opacity) > 0 && Number(control.style.opacity) < 1);
  assert.ok(control.style.transform.includes('scale('));
  step(120);
  assert.equal(control.style.opacity, '');
  assert.equal(control.style.transform, '');
}));

test('视口底部空间不足时水珠锚点锁定右下角并向上展开收回', () => fixture(({ setOpen, menu, list, options, viewport, step }) => {
  viewport.height = 270;
  setOpen(true);
  assert.equal(options.style.transformOrigin, '100% 100%');
  assert.equal(edges(menu)[3], 248.25);
  assert.equal(edges(menu)[2], 800);
  step(80);
  assert.equal(edges(menu)[3], 248.25);
  assert.ok(edges(menu)[1] < 212.25);
  step(160);
  assert.equal(list.style.height, '220px');
  assert.deepEqual(edges(menu), [688, 28.25, 800, 248.25]);
  setOpen(false);
  step(110);
  assert.ok(edges(menu)[1] > 28.25 && edges(menu)[1] < 212.25);
  assert.equal(edges(menu)[3], 248.25);
  step(110);
  assert.equal(menu.style.opacity, '0');
}));

test('紧凑菜单在底栏上方完整展开三项', () => fixture(({ setOpen, menu, list, bounds, viewport }) => {
  viewport.height = 600;
  bounds.top = 470;
  bounds.bottom = 506;
  setOpen(true, true);
  assert.deepEqual(edges(menu), [688, 338, 800, 506]);
  assert.equal(list.style.height, '168px');
  assert.equal(menu.style.borderRadius, '20px');
}, { contentHeight: 168, bottomBoundary: 512 }));

test('锚点两侧空间均不足时平移紧凑菜单以完整显示选项', () => fixture(({ setOpen, menu, bounds, viewport }) => {
  viewport.height = 300;
  bounds.top = 100;
  bounds.bottom = 136;
  setOpen(true, true);
  assert.deepEqual(edges(menu), [688, 12, 800, 180]);
}, { contentHeight: 168, bottomBoundary: 218 }));

test('按内容自适应宽度，超长文案按最大宽度换行并测量高度', () => fixture(({ setOpen, list, menu }) => {
  let calls = 0;
  list.getBoundingClientRect = () => {
    calls++;
    if (calls === 1) {
      assert.equal(list.style.width, 'max-content');
      assert.equal(list.style.height, '');
      return { width: 260, height: 120 };
    }
    assert.equal(list.style.width, '220px');
    assert.equal(list.style.height, '');
    return { width: 220, height: 194.5 };
  };
  setOpen(true, true);
  assert.deepEqual(edges(menu), [580, 212.25, 800, 406.75]);
  assert.equal(list.style.height, '194.5px');
}));

test('长列表超出最大高度时限制滚动区高度', () => fixture(({ setOpen, list }) => {
  setOpen(true, true);
  assert.equal(list.style.height, '320px');
}, { contentHeight: 420 }));

test('仅完全展开后显示滚动条，收起首帧的高度变化小于剩余行程十分之一', () => fixture(({ setOpen, menu, list, step }) => {
  setOpen(true);
  step(239);
  assert.equal(list.classList.contains('is-settled'), false);
  step(1);
  assert.equal(list.classList.contains('is-settled'), true);
  const openedBottom = edges(menu)[3];
  setOpen(false);
  assert.equal(list.classList.contains('is-settled'), false);
  step(1000 / 60);
  assert.ok((openedBottom - edges(menu)[3]) / (openedBottom - 248.25) < 0.1);
  assert.equal(list.style.filter, undefined);
}));

test('反向时沿用当前边界和内容透明度，下一帧直接朝新目标移动', () => fixture(({ setOpen, control, menu, options, step, closed }) => {
  setOpen(true);
  step(80);
  const opening = edges(menu);
  const opacity = options.style.opacity;
  setOpen(false);
  assert.deepEqual(edges(menu), opening);
  assert.equal(options.style.opacity, opacity);
  step(16);
  const closing = edges(menu);
  assert.ok(closing[0] > opening[0]);
  setOpen(true);
  assert.deepEqual(edges(menu), closing);
  step(16);
  assert.ok(edges(menu)[0] < closing[0]);
  step(240);
  assert.equal(closed(), 0);
  assert.equal(control.style.opacity, '0');
}));

test('快速切换、减少动态效果和卸载都会清理待执行的帧与触发器样式', () => fixture(({ motion, setOpen, control, menu, step, media, listeners, frames, closed }) => {
  for (let click = 0; click < 20; click++) {
    setOpen(click % 2 === 0);
    step(28);
  }
  step(240);
  assert.equal(frames.size, 0);
  assert.equal(closed(), 1);

  setOpen(true);
  step(30);
  media.matches = true;
  listeners.forEach(listener => listener());
  assert.deepEqual(edges(menu), [688, 212.25, 800, 432.25]);
  assert.equal(frames.size, 0);
  setOpen(false);
  assert.equal(closed(), 2);
  assert.equal(control.style.opacity, '');
  assert.equal(control.style.transform, '');

  media.matches = false;
  setOpen(true);
  setOpen(false, true);
  assert.equal(closed(), 3);
  assert.equal(frames.size, 0);
  setOpen(true);
  motion.dispose();
  assert.equal(control.style.opacity, '');
  assert.equal(control.style.transform, '');
  assert.equal(frames.size, 0);
  assert.equal(listeners.size, 0);
}));

test('macOS WKWebView 下启用独立合成层安全模糊过渡，展开与收起末帧清除滤镜与变换', () => fixture(({ setOpen, control, options, step }) => {
  setOpen(true);
  step(60);
  assert.ok(options.style.transform.startsWith('translate3d(0, 0, 0) scale('));
  assert.ok(options.style.filter.startsWith('blur('));
  step(180);
  assert.equal(options.style.opacity, '1');
  assert.equal(options.style.filter, 'none');
  assert.equal(options.style.transform, '');

  setOpen(false);
  step(40);
  assert.ok(options.style.transform.startsWith('translate3d(0, 0, 0) scale('));
  assert.ok(options.style.filter.startsWith('blur('));
  step(180);
  assert.equal(control.style.opacity, '');
  assert.equal(control.style.transform, '');
}, { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)' }));
