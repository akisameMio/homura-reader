import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) {
      return {
        url: 'data:text/javascript,' + encodeURIComponent('export default "fake-worker.mjs";'),
        shortCircuit: true
      };
    }
    if (specifier === 'pdfjs-dist/legacy/build/pdf.mjs') {
      return {
        url: 'homura-mock://pdfjs',
        shortCircuit: true
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'homura-mock://pdfjs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const GlobalWorkerOptions = { workerSrc: '' };
          export class PDFDataRangeTransport {}
          export function getDocument() {
            return { promise: Promise.resolve({ numPages: 1 }), destroy: async () => {} };
          }
        `
      };
    }
    return nextLoad(url, context);
  }
});

const originalCreateImageBitmap = globalThis.createImageBitmap;
const originalOffscreenCanvas = globalThis.OffscreenCanvas;
const originalDocument = globalThis.document;
const originalAddEventListener = globalThis.addEventListener;
const originalPostMessage = globalThis.postMessage;

globalThis.document = { baseURI: 'http://localhost:5173/', createElement: () => ({}) };

const { encodeImageBitmapOffscreen } = await import('../src/services/coverThumbCore.ts');
const {
  resetWorkerPoolsForTest,
  setThumbWorkerFactoryForTest
} = await import('../src/services/computeWorkerClient.ts');
const { renderPdfCoverBlob } = await import('../src/services/pdf.ts');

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

  const mock = {
    posted,
    postMessage(message, transfer) {
      posted.push({ message, transfer });
      if (onPostMessage) {
        queueMicrotask(() => onPostMessage(mock, message, transfer));
      }
    },
    addEventListener(type, listener) {
      listeners[type]?.add(listener);
    },
    removeEventListener(type, listener) {
      listeners[type]?.delete(listener);
    },
    terminate() {},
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

function createMockPdfDoc(canvas) {
  let cleanupCount = 0;
  let rendered = false;
  const pdfDoc = {
    async getPage(pageNumber) {
      assert.equal(pageNumber, 1);
      return {
        getViewport({ scale }) {
          return { width: 900 * scale, height: 1200 * scale };
        },
        render({ canvasContext }) {
          assert.ok(canvasContext);
          rendered = true;
          return { promise: Promise.resolve() };
        },
        cleanup() {
          cleanupCount += 1;
        }
      };
    }
  };
  globalThis.document = {
    baseURI: 'http://localhost:5173/',
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return canvas;
    }
  };
  return {
    pdfDoc,
    get cleanupCount() {
      return cleanupCount;
    },
    get rendered() {
      return rendered;
    }
  };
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

test('encodeImageBitmapOffscreen 按指定 MIME 与质量编码并在成功或失败时始终关闭 bitmap', async () => {
  let closedCount = 0;
  let canvasSize = null;
  let contextAlpha = null;
  let drawArgs = null;
  let convertArgs = null;

  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      canvasSize = { width, height };
    }

    getContext(type, options) {
      assert.equal(type, '2d');
      contextAlpha = options?.alpha;
      return {
        drawImage(image, dx, dy, dw, dh) {
          drawArgs = { image, dx, dy, dw, dh };
        }
      };
    }

    async convertToBlob(options) {
      convertArgs = options;
      return new Blob([new Uint8Array([9, 8, 7])], { type: options.type });
    }
  };

  const bitmap = {
    width: 900,
    height: 1200,
    close() {
      closedCount += 1;
    }
  };
  const encoded = await encodeImageBitmapOffscreen({
    bitmap,
    mimeType: 'image/jpeg',
    quality: 0.92
  });

  assert.equal(encoded.size, 3);
  assert.equal(encoded.type, 'image/jpeg');
  assert.deepEqual(canvasSize, { width: 900, height: 1200 });
  assert.equal(contextAlpha, false);
  assert.deepEqual(drawArgs, { image: bitmap, dx: 0, dy: 0, dw: 900, dh: 1200 });
  assert.deepEqual(convertArgs, { type: 'image/jpeg', quality: 0.92 });
  assert.equal(closedCount, 1);

  // convertToBlob 抛出异常时同样关闭 bitmap
  let errorClosed = 0;
  globalThis.OffscreenCanvas = class {
    getContext() {
      return { drawImage() {} };
    }

    async convertToBlob() {
      throw new Error('JPEG encode failed');
    }
  };
  await assert.rejects(
    encodeImageBitmapOffscreen({
      bitmap: {
        width: 300,
        height: 400,
        close() {
          errorClosed += 1;
        }
      },
      mimeType: 'image/jpeg',
      quality: 0.92
    }),
    /JPEG encode failed/
  );
  assert.equal(errorClosed, 1);

  // 缺少 OffscreenCanvas 时抛出明确错误且仍关闭 bitmap
  let missingCanvasClosed = 0;
  delete globalThis.OffscreenCanvas;
  await assert.rejects(
    encodeImageBitmapOffscreen({
      bitmap: {
        width: 300,
        height: 400,
        close() {
          missingCanvasClosed += 1;
        }
      },
      mimeType: 'image/jpeg',
      quality: 0.92
    }),
    /OffscreenCanvas bitmap encoding unavailable/
  );
  assert.equal(missingCanvasClosed, 1);
});

test('thumb.worker 入口同时支持 coverThumb（含/不含 op）与 encodeBitmap', async () => {
  const listeners = [];
  const replies = [];
  let thumbBitmapClosed = 0;
  let encodeBitmapClosed = 0;
  let missingCanvasBitmapClosed = 0;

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
      thumbBitmapClosed += 1;
    }
  });
  globalThis.OffscreenCanvas = class {
    getContext() {
      return { drawImage() {} };
    }

    async convertToBlob(options) {
      return new Blob([new Uint8Array(12)], { type: options.type });
    }
  };

  await import('../src/services/thumb.worker.ts');
  assert.equal(listeners.length, 1);

  // 1. 缺省 op 走 coverThumb
  await listeners[0]({
    data: {
      id: 1,
      payload: {
        blob: new Blob([new Uint8Array(100)], { type: 'image/png' }),
        maxEdge: 480
      }
    }
  });
  assert.equal(replies[0].id, 1);
  assert.equal(replies[0].ok, true);
  assert.equal(replies[0].result.changed, true);
  assert.equal(replies[0].result.blob.type, 'image/webp');
  assert.equal(thumbBitmapClosed, 1);

  // 2. 显式 op: 'coverThumb'
  await listeners[0]({
    data: {
      id: 2,
      op: 'coverThumb',
      payload: {
        blob: new Blob([new Uint8Array(100)], { type: 'image/png' }),
        maxEdge: 480
      }
    }
  });
  assert.equal(replies[1].id, 2);
  assert.equal(replies[1].ok, true);
  assert.equal(replies[1].result.changed, true);
  assert.equal(thumbBitmapClosed, 2);

  // 3. op: 'encodeBitmap'
  await listeners[0]({
    data: {
      id: 3,
      op: 'encodeBitmap',
      payload: {
        bitmap: {
          width: 900,
          height: 1200,
          close() {
            encodeBitmapClosed += 1;
          }
        },
        mimeType: 'image/jpeg',
        quality: 0.92
      }
    }
  });
  assert.equal(replies[2].id, 3);
  assert.equal(replies[2].ok, true);
  assert.equal(replies[2].result.type, 'image/jpeg');
  assert.equal(replies[2].result.size, 12);
  assert.equal(encodeBitmapClosed, 1);

  // 4. 缺少 OffscreenCanvas 时 encodeBitmap 返回序列化错误并关闭 bitmap
  delete globalThis.OffscreenCanvas;
  await listeners[0]({
    data: {
      id: 4,
      op: 'encodeBitmap',
      payload: {
        bitmap: {
          width: 900,
          height: 1200,
          close() {
            missingCanvasBitmapClosed += 1;
          }
        },
        mimeType: 'image/jpeg',
        quality: 0.92
      }
    }
  });
  assert.equal(replies[3].id, 4);
  assert.equal(replies[3].ok, false);
  assert.match(replies[3].error.message, /OffscreenCanvas bitmap encoding unavailable/);
  assert.equal(missingCanvasBitmapClosed, 1);
});

test('renderPdfCoverBlob 优先通过 thumb Worker 转移 ImageBitmap 编码并清理画布', async () => {
  const workerJpegBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' });
  const fakeBitmap = {
    width: 900,
    height: 1200,
    close() {}
  };
  let canvasToBlobCalled = false;
  const mockCanvas = {
    width: 0,
    height: 0,
    getContext(type, options) {
      assert.equal(type, '2d');
      assert.deepEqual(options, { alpha: false });
      return {
        fillStyle: '',
        fillRect() {}
      };
    },
    toBlob() {
      canvasToBlobCalled = true;
      throw new Error('不应走主线程 canvas.toBlob');
    }
  };
  const pdfHandle = createMockPdfDoc(mockCanvas);

  globalThis.createImageBitmap = async (source) => {
    assert.equal(source, mockCanvas);
    assert.equal(mockCanvas.width, 900);
    assert.equal(mockCanvas.height, 1200);
    return fakeBitmap;
  };

  const workers = [];
  setThumbWorkerFactoryForTest(() => {
    const worker = createMockWorker((mock, req) => {
      mock.emitMessage({ id: req.id, ok: true, result: workerJpegBlob });
    });
    workers.push(worker);
    return worker;
  });

  const blob = await renderPdfCoverBlob(pdfHandle.pdfDoc);
  assert.equal(blob, workerJpegBlob);
  assert.equal(canvasToBlobCalled, false);
  assert.equal(pdfHandle.rendered, true);
  assert.equal(pdfHandle.cleanupCount, 1);
  assert.equal(mockCanvas.width, 0);
  assert.equal(mockCanvas.height, 0);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].posted.length, 1);
  assert.equal(workers[0].posted[0].message.op, 'encodeBitmap');
  assert.equal(workers[0].posted[0].message.payload.bitmap, fakeBitmap);
  assert.equal(workers[0].posted[0].message.payload.mimeType, 'image/jpeg');
  assert.equal(workers[0].posted[0].message.payload.quality, 0.92);
  assert.deepEqual(workers[0].posted[0].transfer, [fakeBitmap]);
});

test('renderPdfCoverBlob 在 WorkerInfraError 时回退 canvas.toBlob 并清零画布与调用 page.cleanup()', async () => {
  const fallbackBlob = new Blob([new Uint8Array([5, 6, 7])], { type: 'image/jpeg' });
  let bitmapClosed = 0;
  let toBlobArgs = null;
  const mockCanvas = {
    width: 0,
    height: 0,
    getContext() {
      return {
        fillStyle: '',
        fillRect() {}
      };
    },
    toBlob(callback, mimeType, quality) {
      assert.ok(this.width > 0 && this.height > 0, '回退编码时画布尚未被清零');
      toBlobArgs = { mimeType, quality };
      callback(fallbackBlob);
    }
  };
  const pdfHandle = createMockPdfDoc(mockCanvas);

  globalThis.createImageBitmap = async () => ({
    width: 900,
    height: 1200,
    close() {
      bitmapClosed += 1;
    }
  });

  setThumbWorkerFactoryForTest(() => createMockWorker((mock) => {
    mock.emitError({ message: 'Thumb worker crashed' });
  }));

  const blob = await renderPdfCoverBlob(pdfHandle.pdfDoc);
  assert.equal(blob, fallbackBlob);
  assert.deepEqual(toBlobArgs, { mimeType: 'image/jpeg', quality: 0.92 });
  assert.equal(bitmapClosed, 1);
  assert.equal(pdfHandle.cleanupCount, 1);
  assert.equal(mockCanvas.width, 0);
  assert.equal(mockCanvas.height, 0);
});
