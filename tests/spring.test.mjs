import assert from 'node:assert/strict';
import test from 'node:test';
import { makeAxis, runSpring, stepAxes } from '../src/services/spring.ts';

const MAX_STEP = 1 / 240;
const travelAxis = () => makeAxis(0, 460, 34 / (2 * Math.sqrt(460)));

test('分段滑块在 60Hz 与 120Hz 下保留换向前的速度', () => {
  function simulate(hz) {
    const travel = travelAxis();
    travel.target = 180;
    for (let i = 0; i < hz / 15; i++) stepAxes([travel], 1 / hz, 1, MAX_STEP);
    const before = travel.pos;
    assert.ok(travel.vel > 0);

    travel.target = 0;
    stepAxes([travel], MAX_STEP, 1, MAX_STEP);
    assert.ok(travel.pos > before, '换向后的第一步仍沿原方向前进');
    for (let i = 0; i < hz / 10; i++) stepAxes([travel], 1 / hz, 1, MAX_STEP);
    assert.ok(travel.vel < 0 && travel.pos < before);
    return travel;
  }

  const at60 = simulate(60);
  const at120 = simulate(120);
  assert.ok(Math.abs(at60.pos - at120.pos) < 0.001);
  assert.ok(Math.abs(at60.vel - at120.vel) < 0.001);
});

test('分段滑块继承松手速度，后台长帧后仍收敛并清空动画队列', t => {
  let now = 0;
  let nextFrame = 0;
  const queued = new Map();
  t.mock.method(globalThis.performance, 'now', () => now);
  globalThis.requestAnimationFrame = callback => {
    queued.set(++nextFrame, callback);
    return nextFrame;
  };
  globalThis.cancelAnimationFrame = id => queued.delete(id);
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });

  function frame(ms) {
    now += ms;
    const callbacks = [...queued.values()];
    queued.clear();
    callbacks.forEach(callback => callback(now));
  }

  const travel = travelAxis();
  travel.target = 100;
  travel.vel = -1000;
  let completed = 0;
  const stop = runSpring([travel], () => {}, () => { completed++; }, {
    maxDt: 0.032, maxStep: MAX_STEP, posEpsilon: 0.05, velEpsilon: 0.1
  });
  frame(4);
  assert.ok(travel.pos < 0);
  frame(30_000);
  assert.ok(Math.abs(travel.pos) < 100);
  assert.ok(Math.abs(travel.vel) < 2500);
  for (let i = 0; i < 90 && queued.size; i++) frame(1000 / 120);
  assert.equal(completed, 1);
  assert.equal(travel.pos, 100);
  assert.equal(travel.vel, 0);
  assert.equal(queued.size, 0);

  travel.target = 0;
  const cancelNext = runSpring([travel], () => assert.fail('取消后不应绘制'), () => {});
  cancelNext();
  assert.equal(queued.size, 0);
  stop();
});

test('createSpringLinearEasing 生成解析式弹簧 linear() 曲线并与 evalLinearEasing 吻合', async () => {
  const {
    createSpringLinearEasing,
    evalLinearEasing,
    evalSpringUnit
  } = await import('../src/services/spring.ts');

  // 临界阻尼单调无过冲
  const critical = createSpringLinearEasing({ stiffness: 260, damping: 1, samples: 32 });
  assert.ok(critical.easing.startsWith('linear(0, '));
  assert.ok(critical.easing.endsWith(', 1)'));
  assert.equal(critical.values.length, 33);
  assert.ok(critical.duration >= 400 && critical.duration <= 520);
  for (let i = 1; i < critical.values.length; i++) {
    assert.ok(critical.values[i] >= critical.values[i - 1], '临界阻尼采样应单调不减');
    assert.ok(critical.values[i] <= 1, '临界阻尼不应过冲超过 1');
  }

  // 解析器与生成器求值一致
  for (const u of [0, 0.125, 0.25, 0.5, 0.77, 1]) {
    const parsed = evalLinearEasing(critical.easing, u);
    assert.notEqual(parsed, null);
    assert.ok(Math.abs(parsed - critical.evaluate(u)) < 1e-6);
  }

  // 欠阻尼会产生过冲，过阻尼保持单调且收敛更慢
  const under = createSpringLinearEasing({ stiffness: 320, damping: 0.65, samples: 32 });
  assert.ok(under.values.some(v => v > 1), '欠阻尼弹簧应出现过冲');
  assert.ok(evalSpringUnit(0.2, 260, 1.4) < evalSpringUnit(0.2, 260, 1));

  // 支持带百分比 stop 的 CSS linear() 语法
  assert.ok(Math.abs(evalLinearEasing('linear(0, 0.25 75%, 1)', 0.75) - 0.25) < 1e-6);
  assert.ok(Math.abs(evalLinearEasing('linear(0, 0.25 75%, 1)', 0.375) - 0.125) < 1e-6);
});
