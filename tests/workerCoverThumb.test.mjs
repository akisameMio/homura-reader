import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  COVER_MAX_EDGE,
  WEBP_QUALITY,
  renderCoverThumbnailOffscreen
} from '../src/services/coverThumbCore.ts';
import { createCoverThumbnailWithCanvas } from '../src/services/coverThumb.ts';
import {
  resetWorkerPoolsForTest,
  setThumbWorkerFactoryForTest
} from '../src/services/computeWorkerClient.ts';

const originalCreateImageBitmap = globalThis.createImageBitmap;
const originalOffscreenCanvas = globalThis.OffscreenCanvas;
const originalDocument = globalThis.document;
const originalAddEventListener = globalThis.addEventListener;
const originalPostMessage = globalThis.postMessage;

function restoreGlobal(name, value) {
  if (value === undefined) delete globalThis[name];
  else globalThis[name] = value;
}

function createMockWorker(onPostMessage) {
  const listeners = {
    message: new Set(),
    error: new Set(),
    messageerror: new Set()
  };
  const posted = [];
  let terminated = false;

  const mock = {
    posted,
    get terminated() {
      return terminated;
    },
    postMessage(message, transfer) {
      posted.push({ message, transfer });
      if (onPostMessage) {
        queueMicrotask(() => onPostMessage(mock, message));
      }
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
    }
  };
  return mock;
}

afterEach(() => {
  resetWorkerPoolsForTest();
  setThumbWorkerFactoryForTest(null);
  restoreGlobal('createImageBitmap', originalCreateImageBitmap);
  restoreGlobal('OffscreenCanvas', originalOffscreenCanvas);
  restoreGlobal('document', originalDocument);
  restoreGlobal('addEventListener', originalAddEventListener);
  restoreGlobal('postMessage', originalPostMessage);
});

test('renderCoverThumbnailOffscreen 缩放超限封面并始终释放 bitmap', async () => {
  let closed = false;
  let canvasSize = null;
  let drawArgs = null;
  let convertOptions = null;

  globalThis.createImageBitmap = async () => ({
    width: 1200,
    height: 600,
    close() {
      closed = true;
    }
  });
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      canvasSize = { width, height };
    }

    getContext(type, options) {
      assert.equal(type, '2d');
      assert.deepEqual(options, { alpha: true });
      return {
        drawImage(image, dx, dy, dw, dh) {
          drawArgs = { width: image.width, height: image.height, dx, dy, dw, dh };
        }
      };
    }

    async convertToBlob(options) {
      convertOptions = options;
      return new Blob([new Uint8Array(20)], { type: 'image/webp' });
    }
  };

  const source = new Blob([new Uint8Array(200)], { type: 'image/png' });
  const result = await renderCoverThumbnailOffscreen(source, COVER_MAX_EDGE);

  assert.equal(result.changed, true);
  assert.ok(result.blob);
  assert.equal(result.blob.size, 20);
  assert.deepEqual(canvasSize, { width: 480, height: 240 });
  assert.deepEqual(drawArgs, { width: 1200, height: 600, dx: 0, dy: 0, dw: 480, dh: 240 });
  assert.deepEqual(convertOptions, { type: 'image/webp', quality: WEBP_QUALITY });
  assert.equal(closed, true);
});

test('renderCoverThumbnailOffscreen 在无需缩放或体积未明显缩小时返回 changed=false 并释放 bitmap', async () => {
  let closedCount = 0;
  let offscreenConstructed = false;

  globalThis.createImageBitmap = async () => ({
    width: 400,
    height: 300,
    close() {
      closedCount += 1;
    }
  });
  globalThis.OffscreenCanvas = class {
    constructor() {
      offscreenConstructed = true;
    }
  };

  const smallSource = new Blob([new Uint8Array(100)], { type: 'image/png' });
  const smallResult = await renderCoverThumbnailOffscreen(smallSource, 480);
  assert.deepEqual(smallResult, { changed: false, blob: null });
  assert.equal(offscreenConstructed, false);
  assert.equal(closedCount, 1);

  // 尺寸需要缩放，但转换后的 WebP 体积达到原图 92% 及以上，放弃替换
  globalThis.createImageBitmap = async () => ({
    width: 960,
    height: 960,
    close() {
      closedCount += 1;
    }
  });
  globalThis.OffscreenCanvas = class {
    getContext() {
      return { drawImage() {} };
    }

    async convertToBlob() {
      return new Blob([new Uint8Array(92)], { type: 'image/webp' });
    }
  };

  const largeSource = new Blob([new Uint8Array(100)], { type: 'image/png' });
  const notSmallerResult = await renderCoverThumbnailOffscreen(largeSource, 480);
  assert.deepEqual(notSmallerResult, { changed: false, blob: null });
  assert.equal(closedCount, 2);
});

test('renderCoverThumbnailOffscreen 在编码异常时仍关闭 bitmap，且缺少 OffscreenCanvas 时抛出明确错误', async () => {
  let closed = false;

  globalThis.createImageBitmap = async () => ({
    width: 1000,
    height: 800,
    close() {
      closed = true;
    }
  });
  globalThis.OffscreenCanvas = class {
    getContext() {
      return { drawImage() {} };
    }

    async convertToBlob() {
      throw new Error('WebP encode failed');
    }
  };

  await assert.rejects(
    renderCoverThumbnailOffscreen(new Blob([new Uint8Array(100)], { type: 'image/png' })),
    /WebP encode failed/
  );
  assert.equal(closed, true);

  delete globalThis.OffscreenCanvas;
  await assert.rejects(
    renderCoverThumbnailOffscreen(new Blob([new Uint8Array(100)], { type: 'image/png' })),
    /OffscreenCanvas thumbnail rendering unavailable/
  );
});

test('createCoverThumbnailWithCanvas 优先走缩略图 Worker，并在 Worker 故障时回退主线程 Canvas', async () => {
  const thumbBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' });
  const workers = [];
  let mode = 'success';

  setThumbWorkerFactoryForTest(() => {
    const worker = createMockWorker((mock, req) => {
      if (mode === 'success') {
        mock.emitMessage({ id: req.id, ok: true, result: { changed: true, blob: thumbBlob } });
      } else if (mode === 'unchanged') {
        mock.emitMessage({ id: req.id, ok: true, result: { changed: false, blob: null } });
      } else if (mode === 'infra-error') {
        mock.emitError({ message: 'Thumb worker crashed' });
      } else if (mode === 'unavailable') {
        mock.emitMessage({
          id: req.id,
          ok: false,
          error: { name: 'Error', message: 'OffscreenCanvas thumbnail rendering unavailable' }
        });
      }
    });
    workers.push(worker);
    return worker;
  });

  const source = new Blob([new Uint8Array(500)], { type: 'image/png' });

  // 1. Worker 成功返回缩略图
  const workerResult = await createCoverThumbnailWithCanvas(source, 480);
  assert.equal(workerResult, thumbBlob);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].posted[0].message.payload.maxEdge, 480);

  // 2. Worker 判断无需缩小，保留原 Blob
  mode = 'unchanged';
  const unchangedResult = await createCoverThumbnailWithCanvas(source, 480);
  assert.equal(unchangedResult, source);

  // 3. Worker 抛出 WorkerInfraError 时自动回退主线程 Canvas
  let mainThreadClosed = false;
  let domCanvasUsed = false;
  globalThis.createImageBitmap = async () => ({
    width: 960,
    height: 480,
    close() {
      mainThreadClosed = true;
    }
  });
  delete globalThis.OffscreenCanvas;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      domCanvasUsed = true;
      return {
        width: 0,
        height: 0,
        getContext() {
          return { drawImage() {} };
        },
        toBlob(callback) {
          callback(new Blob([new Uint8Array(15)], { type: 'image/webp' }));
        }
      };
    }
  };

  mode = 'infra-error';
  const fallbackResult = await createCoverThumbnailWithCanvas(source, 480);
  assert.equal(domCanvasUsed, true);
  assert.equal(mainThreadClosed, true);
  assert.equal(fallbackResult?.size, 15);

  // 4. Worker 报告 OffscreenCanvas 不可用时同样回退主线程 DOM Canvas
  mainThreadClosed = false;
  domCanvasUsed = false;
  mode = 'unavailable';
  const unavailableFallbackResult = await createCoverThumbnailWithCanvas(source, 480);
  assert.equal(domCanvasUsed, true);
  assert.equal(mainThreadClosed, true);
  assert.equal(unavailableFallbackResult?.size, 15);
});

test('thumb.worker 入口正确调用 renderCoverThumbnailOffscreen 并回传成功或错误信封', async () => {
  const listeners = [];
  const replies = [];
  let closed = false;

  globalThis.addEventListener = (type, listener) => {
    if (type === 'message') listeners.push(listener);
  };
  globalThis.postMessage = (message) => {
    replies.push(message);
  };
  globalThis.createImageBitmap = async () => ({
    width: 1000,
    height: 500,
    close() {
      closed = true;
    }
  });
  globalThis.OffscreenCanvas = class {
    getContext() {
      return { drawImage() {} };
    }

    async convertToBlob() {
      return new Blob([new Uint8Array(12)], { type: 'image/webp' });
    }
  };

  await import('../src/services/thumb.worker.ts');
  assert.equal(listeners.length, 1);

  await listeners[0]({
    data: {
      id: 7,
      payload: {
        blob: new Blob([new Uint8Array(100)], { type: 'image/png' }),
        maxEdge: 480
      }
    }
  });
  assert.equal(replies.length, 1);
  assert.equal(replies[0].id, 7);
  assert.equal(replies[0].ok, true);
  assert.equal(replies[0].result.changed, true);
  assert.equal(replies[0].result.blob.size, 12);
  assert.equal(closed, true);

  delete globalThis.OffscreenCanvas;
  await listeners[0]({
    data: {
      id: 8,
      payload: {
        blob: new Blob([new Uint8Array(100)], { type: 'image/png' }),
        maxEdge: 480
      }
    }
  });
  assert.equal(replies.length, 2);
  assert.equal(replies[1].id, 8);
  assert.equal(replies[1].ok, false);
  assert.match(replies[1].error.message, /OffscreenCanvas thumbnail rendering unavailable/);
});
