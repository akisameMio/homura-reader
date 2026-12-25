import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TTS_FLOATING_POSITION_STORAGE_KEY,
  clampTtsFloatingCoords,
  coordsToRatio,
  getDefaultTtsFloatingCoords,
  getDockedTtsFloatingCoords,
  getTtsFloatingMoveRange,
  ratioToCoords,
  readStoredTtsFloatingPosition,
  resolveDockSideFromRatio,
  resolveExpandAnchor,
  snapTtsFloatingToEdge,
  writeStoredTtsFloatingPosition
} from '../src/services/ttsFloatingPosition.ts';

function withMockLocalStorage(fn) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value))
    }
  });
  try {
    fn(store);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
}

test('默认坐标位于右下角安全贴边并遵守安全边距', () => {
  const bounds = {
    viewportWidth: 400,
    viewportHeight: 800,
    pillWidth: 120,
    pillHeight: 50,
    insetTop: 24,
    insetBottom: 20,
    insetLeft: 0,
    insetRight: 0,
    margin: 12
  };
  const coords = getDefaultTtsFloatingCoords(bounds, 76);
  assert.equal(coords.x, 400 - 12 - 120);
  assert.equal(coords.y, 800 - 20 - 76 - 50);
});

test('snapTtsFloatingToEdge 按胶囊中心所在半屏吸附至左右安全边并保留纵坐标', () => {
  const bounds = {
    viewportWidth: 500,
    viewportHeight: 900,
    pillWidth: 120,
    pillHeight: 50,
    insetTop: 32,
    insetBottom: 16,
    insetLeft: 8,
    insetRight: 8,
    margin: 12
  };
  assert.deepEqual(snapTtsFloatingToEdge(100, 300, bounds), { x: 20, y: 300, side: 'left' });
  assert.deepEqual(snapTtsFloatingToEdge(260, 420, bounds), { x: 360, y: 420, side: 'right' });
  assert.deepEqual(snapTtsFloatingToEdge(300, -50, bounds), { x: 360, y: 44, side: 'right' });
});

test('getDockedTtsFloatingCoords 与 resolveDockSideFromRatio 按侧边与纵向比例还原贴边坐标', () => {
  const bounds = {
    viewportWidth: 500,
    viewportHeight: 900,
    pillWidth: 120,
    pillHeight: 50,
    insetTop: 20,
    insetBottom: 20,
    insetLeft: 0,
    insetRight: 0,
    margin: 12
  };
  assert.equal(resolveDockSideFromRatio({ xRatio: 0.2, yRatio: 0.5 }), 'left');
  assert.equal(resolveDockSideFromRatio({ xRatio: 0.5, yRatio: 0.5 }), 'right');
  assert.equal(resolveDockSideFromRatio({ xRatio: 1, yRatio: 0.5 }), 'right');

  const leftDocked = getDockedTtsFloatingCoords('left', 0, bounds);
  assert.deepEqual(leftDocked, { x: 12, y: 32 });
  const rightDocked = getDockedTtsFloatingCoords('right', 1, bounds);
  assert.deepEqual(rightDocked, { x: 368, y: 818 });
});

test('小视口下移动范围收敛为居中避免越界或倒置', () => {
  const tiny = {
    viewportWidth: 100,
    viewportHeight: 80,
    pillWidth: 120,
    pillHeight: 50,
    insetTop: 10,
    insetBottom: 10,
    insetLeft: 10,
    insetRight: 10,
    margin: 12
  };
  const range = getTtsFloatingMoveRange(tiny);
  assert.equal(range.minX, -10);
  assert.equal(range.maxX, -10);
  assert.equal(range.minY, 15);
  assert.equal(range.maxY, 15);
  assert.deepEqual(clampTtsFloatingCoords(500, -200, tiny), { x: -10, y: 15 });
});

test('拖动边界夹紧正确拦截四个方向越界', () => {
  const bounds = {
    viewportWidth: 500,
    viewportHeight: 900,
    pillWidth: 120,
    pillHeight: 50,
    insetTop: 32,
    insetBottom: 16,
    insetLeft: 8,
    insetRight: 8,
    margin: 12
  };
  assert.deepEqual(clampTtsFloatingCoords(-50, -50, bounds), { x: 20, y: 44 });
  assert.deepEqual(clampTtsFloatingCoords(999, 999, bounds), { x: 360, y: 822 });
});

test('coordsToRatio 与 ratioToCoords 往返一致并随视口缩放自动适配', () => {
  const desktop = {
    viewportWidth: 1280,
    viewportHeight: 720,
    pillWidth: 128,
    pillHeight: 50,
    insetTop: 28,
    insetBottom: 0,
    insetLeft: 0,
    insetRight: 0,
    margin: 12
  };
  const mobile = {
    viewportWidth: 390,
    viewportHeight: 844,
    pillWidth: 128,
    pillHeight: 50,
    insetTop: 44,
    insetBottom: 34,
    insetLeft: 0,
    insetRight: 0,
    margin: 12
  };
  const ratio = coordsToRatio(desktop.viewportWidth, desktop.viewportHeight, desktop);
  assert.deepEqual(ratio, { xRatio: 1, yRatio: 1 });

  const adapted = ratioToCoords(ratio, mobile);
  assert.equal(adapted.x, 390 - 12 - 128);
  assert.equal(adapted.y, 844 - 34 - 12 - 50);

  const mid = coordsToRatio(576, 335, desktop);
  const back = ratioToCoords(mid, desktop);
  assert.ok(Math.abs(back.x - 576) < 0.01);
  assert.ok(Math.abs(back.y - 335) < 0.01);
});

test('resolveExpandAnchor 靠右自动向左生长，靠左向右生长', () => {
  const bounds = {
    viewportWidth: 390,
    viewportHeight: 844,
    pillWidth: 124,
    pillHeight: 50,
    insetTop: 0,
    insetBottom: 0,
    insetLeft: 0,
    insetRight: 0,
    margin: 12
  };
  assert.equal(resolveExpandAnchor(20, 124, 260, bounds), 'left');
  assert.equal(resolveExpandAnchor(250, 124, 260, bounds), 'right');
  // 极窄视口两侧都吃紧时按中点选边
  const narrow = { ...bounds, viewportWidth: 240 };
  assert.equal(resolveExpandAnchor(10, 124, 260, narrow), 'left');
  assert.equal(resolveExpandAnchor(100, 124, 260, narrow), 'right');
});

test('localStorage 读写校验有效比例并容忍损坏或受限存储', () => {
  withMockLocalStorage(store => {
    assert.equal(readStoredTtsFloatingPosition(), null);
    writeStoredTtsFloatingPosition({ xRatio: 0.25, yRatio: 1.5 });
    assert.deepEqual(readStoredTtsFloatingPosition(), { xRatio: 0.25, yRatio: 1 });

    store.set(TTS_FLOATING_POSITION_STORAGE_KEY, '{not json');
    assert.equal(readStoredTtsFloatingPosition(), null);

    store.set(TTS_FLOATING_POSITION_STORAGE_KEY, JSON.stringify({ xRatio: 'bad', yRatio: 0.5 }));
    assert.equal(readStoredTtsFloatingPosition(), null);
  });

  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); }
    }
  });
  try {
    assert.equal(readStoredTtsFloatingPosition(), null);
    assert.doesNotThrow(() => writeStoredTtsFloatingPosition({ xRatio: 0.5, yRatio: 0.5 }));
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});
