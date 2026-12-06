import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPFS_WRITABLE_UNAVAILABLE,
  putFileWithWritable
} from '../src/services/opfsWorkerCore.ts';
import { getFile, putFile } from '../src/services/opfs.ts';
import {
  resetWorkerPoolsForTest,
  setComputeWorkerFactoryForTest
} from '../src/services/computeWorkerClient.ts';
import { serializeWorkerError } from '../src/services/workerProtocol.ts';

function withMockNavigatorOpfs(rootDirHandle, fn) {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      storage: {
        getDirectory: async () => rootDirHandle
      }
    }
  });
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevDescriptor) {
        Object.defineProperty(globalThis, 'navigator', prevDescriptor);
      } else {
        delete globalThis.navigator;
      }
    });
}

function createMemoryOpfsRoot() {
  const files = new Map();
  const writes = [];
  const options = {};
  function makeDir(prefix = '') {
    const dirs = new Map();
    return {
      async getDirectoryHandle(name, { create = false } = {}) {
        if (!dirs.has(name) && create) dirs.set(name, makeDir(prefix + name + '/'));
        if (!dirs.has(name)) throw new Error('Directory not found: ' + name);
        return dirs.get(name);
      },
      async getFileHandle(name, { create = false } = {}) {
        const key = prefix + name;
        if (!files.has(key) && create) files.set(key, new Blob());
        if (!files.has(key)) throw new Error('File not found: ' + name);
        return {
          getFile: async () => files.get(key),
          async createWritable() {
            const write = { key, closed: false, aborted: false };
            writes.push(write);
            let pending;
            return {
              async write(blob) {
                pending = blob;
                if (options.writeError) throw options.writeError;
              },
              async close() {
                write.closed = true;
                files.set(key, pending);
              },
              async abort() {
                write.aborted = true;
              }
            };
          }
        };
      }
    };
  }
  return { root: makeDir(), writes, options };
}

function createMockComputeWorker(handler) {
  const listeners = { message: new Set(), error: new Set(), messageerror: new Set() };
  const posted = [];
  let terminated = false;

  const worker = {
    posted,
    get terminated() {
      return terminated;
    },
    addEventListener(type, fn) {
      listeners[type]?.add(fn);
    },
    removeEventListener(type, fn) {
      listeners[type]?.delete(fn);
    },
    terminate() {
      terminated = true;
    },
    postMessage(message) {
      posted.push(message);
      queueMicrotask(async () => {
        if (terminated) return;
        await handler(message, {
          reply(result) {
            for (const fn of listeners.message) {
              fn({ data: { id: message.id, ok: true, result } });
            }
          },
          failTask(err) {
            for (const fn of listeners.message) {
              fn({ data: { id: message.id, ok: false, error: serializeWorkerError(err) } });
            }
          },
          crash(errMessage = 'Worker crashed') {
            for (const fn of listeners.error) {
              fn({ message: errMessage });
            }
          }
        });
      });
    }
  };
  return worker;
}

test('OPFS 写入成功后以新内容替换整个文件，写入失败保留旧内容', async () => {
  const memory = createMemoryOpfsRoot();
  await withMockNavigatorOpfs(memory.root, async () => {
    const path = await putFileWithWritable('book/source.cbz', new Blob([new Uint8Array(2 * 1024 * 1024)]));
    assert.equal((await getFile(path)).size, 2 * 1024 * 1024);
    memory.options.writeError = Object.assign(new Error('Storage quota exceeded'), { name: 'QuotaExceededError' });
    await assert.rejects(putFileWithWritable(path, new Blob(['replacement'])), { name: 'QuotaExceededError' });
    assert.equal((await getFile(path)).size, 2 * 1024 * 1024);
    assert.equal(memory.writes[1].aborted, true);
    assert.equal(memory.writes[1].closed, false);

    delete memory.options.writeError;
    await putFileWithWritable(path, new Blob(['replacement']));
    assert.equal(await (await getFile(path)).text(), 'replacement');
  });
});

test('putFile 优先路由到 Compute Worker，保留相同的原子写入语义', async () => {
  const memory = createMemoryOpfsRoot();
  const worker = createMockComputeWorker(async (message, ctx) => {
    assert.equal(message.op, 'opfsPutFile');
    ctx.reply(await putFileWithWritable(message.payload.path, message.payload.blob));
  });
  setComputeWorkerFactoryForTest(() => worker);
  try {
    await withMockNavigatorOpfs(memory.root, async () => {
      const path = await putFile('book-worker/novel.txt', new Blob(['worker-opfs-bytes']));
      assert.equal(worker.posted.length, 1);
      assert.equal(memory.writes.length, 1);
      assert.equal(await (await getFile(path)).text(), 'worker-opfs-bytes');
    });
  } finally {
    resetWorkerPoolsForTest();
  }
});

test('Worker 崩溃或缺少写入 API 时回退主线程，配额错误保持原样', async () => {
  const memory = createMemoryOpfsRoot();
  const cases = [
    (_msg, ctx) => ctx.crash(),
    (_msg, ctx) => ctx.failTask(new Error(OPFS_WRITABLE_UNAVAILABLE)),
    (_msg, ctx) => ctx.failTask(Object.assign(new Error('Storage quota exceeded'), { name: 'QuotaExceededError' }))
  ];

  try {
    await withMockNavigatorOpfs(memory.root, async () => {
      for (const [index, handler] of cases.entries()) {
        setComputeWorkerFactoryForTest(() => createMockComputeWorker(handler));
        const pending = putFile('book-fallback/' + index + '.txt', new Blob(['fallback']));
        if (index === 2) {
          await assert.rejects(pending, { name: 'QuotaExceededError' });
        } else {
          assert.equal(await (await getFile(await pending)).text(), 'fallback');
        }
      }
      assert.equal(memory.writes.length, 2);
    });
  } finally {
    resetWorkerPoolsForTest();
  }
});

test('Worker 和主线程的 OPFS 写入均拒绝无效路径', async () => {
  await assert.rejects(putFileWithWritable('only-one', new Blob(['x'])), /OPFS 路径无效/);
  await assert.rejects(putFile('only-one', new Blob(['x'])), /OPFS 路径无效/);
});
