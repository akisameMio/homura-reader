import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  canUseComputeWorker,
  canUseThumbWorker,
  isWorkerInfraError,
  resetWorkerPoolsForTest,
  runBitmapEncodeTask,
  runComputeTask,
  runThumbTask,
  setComputeWorkerFactoryForTest,
  setThumbWorkerFactoryForTest
} from '../src/services/computeWorkerClient.ts';
import {
  WorkerInfraError,
  WorkerTaskError,
  deserializeWorkerError,
  serializeWorkerError
} from '../src/services/workerProtocol.ts';
import { handleComputeTask } from '../src/services/computeWorkerCore.ts';

function createMockWorker() {
  const listeners = {
    message: new Set(),
    error: new Set(),
    messageerror: new Set()
  };
  const posted = [];
  let terminated = false;

  return {
    posted,
    get terminated() {
      return terminated;
    },
    postMessage(message, transfer) {
      posted.push({ message, transfer });
    },
    addEventListener(type, listener) {
      listeners[type]?.add(listener);
    },
    removeEventListener(type, listener) {
      listeners[type]?.delete(listener);
    },
    terminate() {
      terminated = true;
    },
    emitMessage(data) {
      for (const listener of [...listeners.message]) {
        listener({ data });
      }
    },
    emitError(event = { message: 'Worker crashed' }) {
      for (const listener of [...listeners.error]) {
        listener(event);
      }
    },
    emitMessageError() {
      for (const listener of [...listeners.messageerror]) {
        listener({});
      }
    },
    listenerCount(type) {
      return listeners[type]?.size ?? 0;
    }
  };
}

const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const originalWorkerDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');

function restoreGlobalDescriptor(name, descriptor) {
  if (descriptor) {
    Object.defineProperty(globalThis, name, descriptor);
  } else {
    delete globalThis[name];
  }
}

afterEach(() => {
  resetWorkerPoolsForTest();
  setComputeWorkerFactoryForTest(null);
  setThumbWorkerFactoryForTest(null);
  restoreGlobalDescriptor('navigator', originalNavigatorDescriptor);
  restoreGlobalDescriptor('Worker', originalWorkerDescriptor);
});

test('RPC 往返调用与能力探测（compute 与 thumb 池）', async () => {
  assert.equal(canUseComputeWorker(), typeof globalThis.Worker !== 'undefined');
  assert.equal(canUseThumbWorker(), typeof globalThis.Worker !== 'undefined');

  const computeWorkers = [];
  setComputeWorkerFactoryForTest(() => {
    const worker = createMockWorker();
    computeWorkers.push(worker);
    queueMicrotask(() => {
      const req = worker.posted[0]?.message;
      if (req) {
        worker.emitMessage({ id: req.id, ok: true, result: 'decoded-text' });
      }
    });
    return worker;
  });

  const thumbWorkers = [];
  setThumbWorkerFactoryForTest(() => {
    const worker = createMockWorker();
    thumbWorkers.push(worker);
    queueMicrotask(() => {
      const req = worker.posted[0]?.message;
      if (req) {
        worker.emitMessage({
          id: req.id,
          ok: true,
          result: { changed: true, blob: new Blob(['thumb']) }
        });
      }
    });
    return worker;
  });

  assert.equal(canUseComputeWorker(), true);
  assert.equal(canUseThumbWorker(), true);

  const decoded = await runComputeTask('decodeTxt', { bytes: new Uint8Array([1, 2, 3]) });
  assert.equal(decoded, 'decoded-text');
  assert.equal(computeWorkers.length, 1);
  assert.equal(computeWorkers[0].posted[0].message.op, 'decodeTxt');

  const thumb = await runThumbTask({ blob: new Blob(['src']), maxEdge: 480 });
  assert.equal(thumb.changed, true);
  assert.equal(await thumb.blob.text(), 'thumb');
  assert.equal(thumbWorkers.length, 1);
  assert.equal(thumbWorkers[0].posted[0].message.op, 'coverThumb');
  assert.equal(thumbWorkers[0].posted[0].message.payload.maxEdge, 480);
});

test('runBitmapEncodeTask 通过 thumbPool 发送 encodeBitmap 并透传 transfer', async () => {
  const workers = [];
  setThumbWorkerFactoryForTest(() => {
    const worker = createMockWorker();
    workers.push(worker);
    return worker;
  });

  const mockBitmap = { width: 100, height: 200, close() {} };
  const payload = { bitmap: mockBitmap, mimeType: 'image/webp', quality: 0.85 };
  const promise = runBitmapEncodeTask(payload, { transfer: [mockBitmap] });

  assert.equal(workers.length, 1);
  assert.equal(workers[0].posted.length, 1);
  const posted = workers[0].posted[0];
  assert.equal(posted.message.op, 'encodeBitmap');
  assert.deepEqual(posted.message.payload, payload);
  assert.deepEqual(posted.transfer, [mockBitmap]);

  const encoded = new Blob(['webp-bytes'], { type: 'image/webp' });
  workers[0].emitMessage({ id: posted.message.id, ok: true, result: encoded });
  const result = await promise;
  assert.equal(await result.text(), 'webp-bytes');
});

test('Transferable 列表透传到 worker.postMessage', async () => {
  const workers = [];
  setComputeWorkerFactoryForTest(() => {
    const worker = createMockWorker();
    workers.push(worker);
    return worker;
  });

  const bytes = new Uint8Array([10, 20, 30]);
  const promise = runComputeTask(
    'decodeTxt',
    { bytes },
    { transfer: [bytes.buffer] }
  );

  assert.equal(workers.length, 1);
  assert.equal(workers[0].posted.length, 1);
  assert.deepEqual(workers[0].posted[0].transfer, [bytes.buffer]);

  const req = workers[0].posted[0].message;
  workers[0].emitMessage({ id: req.id, ok: true, result: 'ok' });
  assert.equal(await promise, 'ok');
});

test('并发任务在最多 2 个 Worker 间按最小负载调度，单核设备限制为 1 个', async () => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { hardwareConcurrency: 8 }
  });

  const workers = [];
  setComputeWorkerFactoryForTest(() => {
    const worker = createMockWorker();
    workers.push(worker);
    return worker;
  });

  const p1 = runComputeTask('decodeTxt', { bytes: new Uint8Array([1]) });
  const p2 = runComputeTask('decodeTxt', { bytes: new Uint8Array([2]) });
  const p3 = runComputeTask('decodeTxt', { bytes: new Uint8Array([3]) });

  // 2 个并发任务扩容至 2 个 Worker，第 3 个不再新增第 3 个 Worker
  assert.equal(workers.length, 2);
  assert.equal(workers[0].posted.length, 2);
  assert.equal(workers[1].posted.length, 1);

  for (const w of workers) {
    for (const item of w.posted) {
      w.emitMessage({ id: item.message.id, ok: true, result: `r-${item.message.id}` });
    }
  }
  assert.deepEqual(await Promise.all([p1, p2, p3]), ['r-1', 'r-2', 'r-3']);

  // 全部空闲后再次派发任务应复用已有 Worker
  const p4 = runComputeTask('decodeTxt', { bytes: new Uint8Array([4]) });
  assert.equal(workers.length, 2);
  const req4 = workers[0].posted[2].message;
  workers[0].emitMessage({ id: req4.id, ok: true, result: 'r-4' });
  assert.equal(await p4, 'r-4');

  // 单核上限校验
  resetWorkerPoolsForTest();
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { hardwareConcurrency: 1 }
  });
  const singleCoreWorkers = [];
  setComputeWorkerFactoryForTest(() => {
    const worker = createMockWorker();
    singleCoreWorkers.push(worker);
    return worker;
  });

  const s1 = runComputeTask('decodeTxt', { bytes: new Uint8Array([1]) });
  const s2 = runComputeTask('decodeTxt', { bytes: new Uint8Array([2]) });
  assert.equal(singleCoreWorkers.length, 1);
  assert.equal(singleCoreWorkers[0].posted.length, 2);
  for (const item of singleCoreWorkers[0].posted) {
    singleCoreWorkers[0].emitMessage({ id: item.message.id, ok: true, result: 'ok' });
  }
  await Promise.all([s1, s2]);
});

test('任务异常保留 name 与 code，且不被判定为 WorkerInfraError', async () => {
  const workers = [];
  setComputeWorkerFactoryForTest(() => {
    const worker = createMockWorker();
    workers.push(worker);
    return worker;
  });

  const errObj = Object.assign(new Error('ZIP 炸弹超限'), {
    name: 'NativeBridgeError',
    code: 'NATIVE_SECURITY_LIMIT'
  });
  const serialized = serializeWorkerError(errObj);
  assert.deepEqual(serialized, {
    name: 'NativeBridgeError',
    message: 'ZIP 炸弹超限',
    code: 'NATIVE_SECURITY_LIMIT'
  });
  const deserialized = deserializeWorkerError(serialized);
  assert.equal(deserialized instanceof WorkerTaskError, true);
  assert.equal(deserialized.name, 'NativeBridgeError');
  assert.equal(deserialized.code, 'NATIVE_SECURITY_LIMIT');

  const taskPromise = runComputeTask('decodeTxt', { bytes: new Uint8Array([1]) });
  const req = workers[0].posted[0].message;
  workers[0].emitMessage({ id: req.id, ok: false, error: serialized });

  await assert.rejects(taskPromise, (err) => {
    assert.equal(err instanceof WorkerTaskError, true);
    assert.equal(err.name, 'NativeBridgeError');
    assert.equal(err.code, 'NATIVE_SECURITY_LIMIT');
    assert.equal(err.message, 'ZIP 炸弹超限');
    assert.equal(isWorkerInfraError(err), false);
    return true;
  });
  assert.equal(workers[0].terminated, false);
});

test('Worker 运行时崩溃会拒绝在途任务并销毁坏实例，随后自动拉起新 Worker 恢复', async () => {
  const workers = [];
  setComputeWorkerFactoryForTest(() => {
    const worker = createMockWorker();
    workers.push(worker);
    return worker;
  });

  const failingTask = runComputeTask('decodeTxt', { bytes: new Uint8Array([1]) });
  assert.equal(workers.length, 1);
  workers[0].emitError({ message: 'Out of memory' });

  await assert.rejects(failingTask, (err) => {
    assert.equal(err instanceof WorkerInfraError, true);
    assert.equal(isWorkerInfraError(err), true);
    assert.match(err.message, /Out of memory/);
    return true;
  });
  assert.equal(workers[0].terminated, true);
  assert.equal(canUseComputeWorker(), true);

  // 下一个任务可正常新建 Worker
  const recoveryTask = runComputeTask('decodeTxt', { bytes: new Uint8Array([2]) });
  assert.equal(workers.length, 2);
  const req2 = workers[1].posted[0].message;
  workers[1].emitMessage({ id: req2.id, ok: true, result: 'recovered' });
  assert.equal(await recoveryTask, 'recovered');

  // messageerror 同样触发重建并抛 WorkerInfraError
  const msgErrTask = runComputeTask('decodeTxt', { bytes: new Uint8Array([3]) });
  workers[1].emitMessageError();
  await assert.rejects(msgErrTask, (err) => isWorkerInfraError(err));
  assert.equal(workers[1].terminated, true);
  assert.equal(canUseComputeWorker(), true);
});

test('Worker 构造函数同步抛出异常时永久禁用该池', async () => {
  let spawnAttempts = 0;
  setComputeWorkerFactoryForTest(() => {
    spawnAttempts += 1;
    throw new Error('CSP blocked module worker');
  });

  assert.equal(canUseComputeWorker(), true);

  await assert.rejects(
    runComputeTask('decodeTxt', { bytes: new Uint8Array([1]) }),
    (err) => isWorkerInfraError(err) && /CSP blocked module worker/.test(err.message)
  );
  assert.equal(spawnAttempts, 1);
  assert.equal(canUseComputeWorker(), false);

  // 禁用后不再重复调用 factory
  await assert.rejects(
    runComputeTask('decodeTxt', { bytes: new Uint8Array([2]) }),
    (err) => isWorkerInfraError(err)
  );
  assert.equal(spawnAttempts, 1);
});

test('Worker 空闲超时后自动 terminate，期间有新任务则重置计时器', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const computeWorkers = [];
  setComputeWorkerFactoryForTest(() => {
    const worker = createMockWorker();
    computeWorkers.push(worker);
    return worker;
  });

  const thumbWorkers = [];
  setThumbWorkerFactoryForTest(() => {
    const worker = createMockWorker();
    thumbWorkers.push(worker);
    return worker;
  });

  // Compute 池：60_000ms 空闲回收，活动后重置计时器
  const p1 = runComputeTask('decodeTxt', { bytes: new Uint8Array([1]) });
  workersEmitOk(computeWorkers[0], 'first');
  await p1;

  t.mock.timers.tick(50_000);
  assert.equal(computeWorkers[0].terminated, false);

  const p2 = runComputeTask('decodeTxt', { bytes: new Uint8Array([2]) });
  workersEmitOk(computeWorkers[0], 'second');
  await p2;

  // 若未重置，再过 10_000ms 就会超时；重置后需重新满 60_000ms
  t.mock.timers.tick(59_999);
  assert.equal(computeWorkers[0].terminated, false);
  t.mock.timers.tick(1);
  assert.equal(computeWorkers[0].terminated, true);

  // Thumb 池：30_000ms 空闲回收
  const tp = runThumbTask({ blob: new Blob(['a']), maxEdge: 480 });
  workersEmitOk(thumbWorkers[0], { changed: false, blob: null });
  await tp;

  t.mock.timers.tick(29_999);
  assert.equal(thumbWorkers[0].terminated, false);
  t.mock.timers.tick(1);
  assert.equal(thumbWorkers[0].terminated, true);
});

test('AbortSignal 支持调用前取消与在途取消', async () => {
  let spawned = 0;
  const workers = [];
  setComputeWorkerFactoryForTest(() => {
    spawned += 1;
    const worker = createMockWorker();
    workers.push(worker);
    return worker;
  });

  // 调用前已中止：不创建 Worker，直接返回 AbortError
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    runComputeTask('decodeTxt', { bytes: new Uint8Array([1]) }, { signal: preAborted.signal }),
    (err) => err?.name === 'AbortError'
  );
  assert.equal(spawned, 0);

  // 在途中止：移除 pending 处理并拒绝，后续迟到回包静默忽略
  const controller = new AbortController();
  const inFlight = runComputeTask(
    'decodeTxt',
    { bytes: new Uint8Array([2]) },
    { signal: controller.signal }
  );
  assert.equal(spawned, 1);
  const req = workers[0].posted[0].message;

  controller.abort('user cancelled');
  await assert.rejects(inFlight, (err) => err?.name === 'AbortError');

  // 迟到响应不应抛未捕获异常
  workers[0].emitMessage({ id: req.id, ok: true, result: 'late-result' });
  assert.equal(workers[0].terminated, false);
});

test('computeWorkerCore 分发真实计算任务并对未知操作抛出异常', async () => {
  const decoded = await handleComputeTask('decodeTxt', {
    bytes: new TextEncoder().encode('hello worker')
  });
  assert.equal(decoded.result, 'hello worker');

  await assert.rejects(
    handleComputeTask('unknownOp', {}),
    /Unsupported compute task: unknownOp/
  );
});

test('compute.worker 与 thumb.worker 入口处理 message 并返回序列化结果或错误', async () => {
  const originalAddEventListener = globalThis.addEventListener;
  const originalPostMessage = globalThis.postMessage;

  const handlers = [];
  const replies = [];
  globalThis.addEventListener = (type, listener) => {
    if (type === 'message') handlers.push(listener);
  };
  globalThis.postMessage = (message, transfer) => {
    replies.push({ message, transfer });
  };

  try {
    await import('../src/services/compute.worker.ts');
    await import('../src/services/thumb.worker.ts');
    assert.equal(handlers.length, 2);

    await handlers[0]({
      data: { id: 10, op: 'sanitizeEpubCssBatch', payload: { styles: ['body { color: red; position: fixed; }'] } }
    });
    assert.equal(replies[0].message.id, 10);
    assert.equal(replies[0].message.ok, true);
    assert.match(replies[0].message.result[0], /color: red/);
    assert.equal(/position\s*:\s*fixed/i.test(replies[0].message.result[0]), false);

    await handlers[0]({ data: { id: 11, op: 'unknownOp', payload: {} } });
    assert.equal(replies[1].message.id, 11);
    assert.equal(replies[1].message.ok, false);
    assert.match(replies[1].message.error.message, /Unsupported compute task/);

    await handlers[1]({ data: { id: 12, payload: { blob: new Blob(['x']), maxEdge: 480 } } });
    assert.equal(replies[2].message.id, 12);
    assert.equal(replies[2].message.ok, false);
    assert.match(replies[2].message.error.message, /OffscreenCanvas thumbnail rendering unavailable/);
  } finally {
    if (originalAddEventListener === undefined) delete globalThis.addEventListener;
    else globalThis.addEventListener = originalAddEventListener;
    if (originalPostMessage === undefined) delete globalThis.postMessage;
    else globalThis.postMessage = originalPostMessage;
  }
});

function workersEmitOk(worker, result) {
  const last = worker.posted[worker.posted.length - 1];
  worker.emitMessage({ id: last.message.id, ok: true, result });
}
