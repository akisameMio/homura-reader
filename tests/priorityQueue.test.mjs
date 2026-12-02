import test from 'node:test';
import assert from 'node:assert/strict';
import { createPriorityQueue } from '../src/services/priorityQueue.ts';

test('高优先级任务永远插队在低优先级等待任务之前，同优先级保持 FIFO', async () => {
  const queue = createPriorityQueue();
  const order = [];
  const gate = Promise.withResolvers();

  const t1 = queue.enqueue(async () => {
    order.push('first-running');
    await gate.promise;
    return 1;
  }, 'low', 'p1');
  const t2 = queue.enqueue(async () => {
    order.push('low-1');
    return 2;
  }, 'low', 'p2');
  const t3 = queue.enqueue(async () => {
    order.push('low-2');
    return 3;
  }, 'low', 'p3');
  const t4 = queue.enqueue(async () => {
    order.push('high-1');
    return 4;
  }, 'high', 'p4');
  const t5 = queue.enqueue(async () => {
    order.push('high-2');
    return 5;
  }, 'high', 'p5');

  assert.equal(queue.pendingCount, 4);
  gate.resolve();
  assert.deepEqual(await Promise.all([t1, t2, t3, t4, t5]), [1, 2, 3, 4, 5]);
  assert.deepEqual(order, ['first-running', 'high-1', 'high-2', 'low-1', 'low-2']);
});

test('promote(key) 可将等待中的低优先级任务即时提权为高优先级', async () => {
  const queue = createPriorityQueue();
  const order = [];
  const gate = Promise.withResolvers();

  const running = queue.enqueue(async () => {
    order.push('running');
    await gate.promise;
  }, 'low', 'active');
  const lowA = queue.enqueue(async () => { order.push('low-a'); }, 'low', 'page-10');
  const lowB = queue.enqueue(async () => { order.push('low-b'); }, 'low', 'page-11');

  assert.equal(queue.promote('page-11'), true);
  assert.equal(queue.promote('non-existent'), false);

  gate.resolve();
  await Promise.all([running, lowA, lowB]);
  assert.deepEqual(order, ['running', 'low-b', 'low-a']);
});

test('队列中单个任务抛错不会阻塞后续任务继续执行', async () => {
  const queue = createPriorityQueue();
  const bad = queue.enqueue(async () => {
    throw new Error('boom');
  }, 'high');
  const ok = queue.enqueue(async () => 'recovered', 'low');

  await assert.rejects(bad, /boom/);
  assert.equal(await ok, 'recovered');
});
