import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

let lastGetDocumentArg = null;
let lastTransport = null;
let taskDestroyed = 0;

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
          export class PDFDataRangeTransport {
            constructor(length, initialData, progressiveDone) {
              this.length = length;
              this.initialData = initialData;
              this.progressiveDone = progressiveDone;
              this.received = [];
            }
            onDataRange(begin, chunk) {
              this.received.push({ begin, length: chunk.byteLength });
            }
          }
          export function getDocument(params) {
            globalThis.__pdfMockOnGetDocument?.(params);
            const task = {
              promise: globalThis.__pdfMockPromise ?? Promise.resolve({ numPages: 3 }),
              destroy: async () => {
                globalThis.__pdfMockOnDestroy?.();
              }
            };
            return task;
          }
        `
      };
    }
    return nextLoad(url, context);
  }
});

globalThis.document = { baseURI: 'http://localhost:5173/', createElement: () => ({}) };
globalThis.__pdfMockOnGetDocument = (params) => {
  lastGetDocumentArg = params;
  lastTransport = params.range ?? null;
};
globalThis.__pdfMockOnDestroy = () => {
  taskDestroyed += 1;
};

const {
  clampPdfRenderScale,
  destroyPdfDocument,
  openPdfDocument,
  openRemotePdfDocument
} = await import('../src/services/pdf.ts');
const { discardParsedBook, parsePdfFileLazy } = await import('../src/services/parsers.ts');
const { parseRangeBook } = await import('../src/services/bookSourceOpen.ts');

test('超大/超长 PDF 页面渲染缩放会收敛在画布安全边界内', () => {
  const normal = clampPdfRenderScale(800, 1200, 1600);
  assert.equal(normal, 2);

  const tall = clampPdfRenderScale(800, 30000, 1600);
  assert.ok(tall * 30000 <= 4096 + 1e-6, '高度不能超过 MAX_CANVAS_EDGE');
  assert.ok((tall * 800) * (tall * 30000) <= 16 * 1024 * 1024 + 1, '总像素不能超过安全上限');

  const invalid = clampPdfRenderScale(0, -10, 1600);
  assert.ok(Number.isFinite(invalid) && invalid > 0, '非法页面尺寸不应产生 NaN/Infinity');
});

test('大体积本地 PDF 使用 File.slice 分块加载，不调用整本 arrayBuffer()', async () => {
  lastGetDocumentArg = null;
  lastTransport = null;
  taskDestroyed = 0;

  const totalSize = 64 * 1024 * 1024;
  const sliceCalls = [];
  const fakeLargeFile = {
    size: totalSize,
    async arrayBuffer() {
      throw new Error('大 PDF 不应调用整本 arrayBuffer()');
    },
    slice(start = 0, end = totalSize) {
      sliceCalls.push([start, end]);
      return new Blob([new Uint8Array(Math.max(0, end - start))]);
    }
  };

  const doc = await openPdfDocument(fakeLargeFile);
  assert.equal(doc.numPages, 3);
  assert.ok(lastGetDocumentArg?.range, '应启用 PDFDataRangeTransport');
  assert.equal(lastGetDocumentArg.disableAutoFetch, true);
  assert.equal(lastGetDocumentArg.disableStream, true);

  // 触发越过文件尾部的 Range 请求，确认会自动截断到 totalSize
  lastTransport.requestDataRange(totalSize - 1024, totalSize + 4096);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(sliceCalls, [[totalSize - 1024, totalSize]]);
  assert.deepEqual(lastTransport.received, [{ begin: totalSize - 1024, length: 1024 }]);

  await destroyPdfDocument(doc);
  assert.equal(taskDestroyed, 1);
});

test('小体积本地 PDF 仍可直接走 arrayBuffer() 并附带可销毁的 loadingTask', async () => {
  lastGetDocumentArg = null;
  taskDestroyed = 0;

  const smallFile = new Blob([new Uint8Array(1024)]);
  const doc = await openPdfDocument(smallFile);
  assert.equal(doc.numPages, 3);
  assert.ok(lastGetDocumentArg?.data instanceof ArrayBuffer);

  await destroyPdfDocument(doc);
  assert.equal(taskDestroyed, 1);
});

test('openRemotePdfDocument 会截断超出文件长度的末尾 Range 请求', async () => {
  const reads = [];
  const opened = await openRemotePdfDocument({
    size: 5000,
    async read(start, end) {
      reads.push([start, end]);
      return new Uint8Array(end - start);
    }
  });
  lastTransport.requestDataRange(4096, 8192);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(reads, [[4096, 5000]]);
  await opened.destroy();
});

test('openRemotePdfDocument 在单次分块读取瞬态失败时会自动重试且不销毁整本 PDF', async () => {
  taskDestroyed = 0;
  let attempts = 0;
  const opened = await openRemotePdfDocument({
    size: 5000,
    async read(start, end) {
      attempts += 1;
      if (attempts === 1) throw new Error('transient read error');
      return new Uint8Array(end - start);
    }
  });
  lastTransport.requestDataRange(0, 1024);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(attempts, 2);
  assert.equal(taskDestroyed, 0, '单次分块读取失败不应销毁 pdfDoc');
  assert.deepEqual(lastTransport.received, [{ begin: 0, length: 1024 }]);
  await opened.destroy();
});

test('PDF 打开期间分块连续失败会拒绝打开并关闭源文件', async () => {
  taskDestroyed = 0;
  let sourceClosed = 0;
  let attempts = 0;
  const onGetDocument = globalThis.__pdfMockOnGetDocument;
  const transportReady = Promise.withResolvers();
  globalThis.__pdfMockOnGetDocument = params => {
    onGetDocument(params);
    transportReady.resolve(lastTransport);
  };
  globalThis.__pdfMockPromise = new Promise(() => {});
  try {
    const pending = openRemotePdfDocument({
      size: 5000,
      async read() {
        attempts++;
        throw new Error('文件暂不可读');
      },
      close() { sourceClosed++; }
    });
    const transport = await transportReady.promise;
    transport.requestDataRange(0, 1024);
    await assert.rejects(pending, /文件暂不可读/);
    assert.equal(attempts, 2);
    assert.deepEqual(transport.received, []);
    assert.equal(taskDestroyed, 1);
    assert.equal(sourceClosed, 1);
  } finally {
    delete globalThis.__pdfMockPromise;
    globalThis.__pdfMockOnGetDocument = onGetDocument;
  }
});

test('discardParsedBook 在只有 pdfDoc.destroy() 而无 loadingTask 时也能正确释放', async () => {
  let destroyed = 0;
  await discardParsedBook({
    id: 'pdf_test',
    type: 'manga',
    format: 'pdf',
    title: 'test',
    pdfDoc: {
      async destroy() {
        destroyed += 1;
      }
    }
  });
  assert.equal(destroyed, 1);
});

test('关闭阅读会话销毁 PDF，迟到页图会立即回收并保留书架封面', async () => {
  const { createReadingSession } = await import('../src/services/readingSession.ts');
  const { ensurePageUrlLoaded } = await import('../src/services/pagination.ts');
  const cover = URL.createObjectURL(new Blob(['封面']));
  const late = URL.createObjectURL(new Blob(['迟到页图']));
  const page = Promise.withResolvers();
  taskDestroyed = 0;
  const session = createReadingSession('pdf-session', async signal => ({
    id: 'pdf-session', type: 'manga', cover, pdfDoc: await openPdfDocument(new Blob(['PDF']), signal),
    pageItems: [{ render: () => page.promise }]
  }), { borrowedCover: cover });
  try {
    const book = await session.ready;
    const loading = ensurePageUrlLoaded(book.pageItems[0]);
    await session.close();
    page.resolve(late);
    assert.equal(await loading, '');
    assert.equal(taskDestroyed, 1);
    assert.equal(await (await fetch(cover)).text(), '封面');
    await assert.rejects(fetch(late));
  } finally {
    URL.revokeObjectURL(cover);
    URL.revokeObjectURL(late);
  }
});

test('parsePdfFileLazy 延后书签目录解析，metadataOnly 时跳过封面渲染', async () => {
  let outlineCalls = 0;
  let getPageCalls = 0;
  const previousPromise = globalThis.__pdfMockPromise;
  globalThis.__pdfMockPromise = Promise.resolve({
    numPages: 4,
    async getOutline() {
      outlineCalls += 1;
      return [{ title: '第一章', dest: [0], items: [] }];
    },
    async getPage() {
      getPageCalls += 1;
      throw new Error('metadataOnly 不应渲染封面页');
    }
  });
  try {
    const parsed = await parsePdfFileLazy(new File([new Uint8Array(256)], 'sample.pdf'), { metadataOnly: true });
    assert.ok(parsed);
    assert.equal(parsed.outline, null);
    assert.equal(parsed.cover, null);
    assert.equal(parsed.coverBlob, null);
    assert.equal(outlineCalls, 0);
    assert.equal(getPageCalls, 0);
    await discardParsedBook(parsed);
  } finally {
    if (previousPromise === undefined) delete globalThis.__pdfMockPromise;
    else globalThis.__pdfMockPromise = previousPromise;
  }
});

test('parseRangeBook 解析本地 PDF 使用 256 KB 分块且不阻塞在目录解析上', async () => {
  lastGetDocumentArg = null;
  let outlineCalls = 0;
  const previousPromise = globalThis.__pdfMockPromise;
  globalThis.__pdfMockPromise = Promise.resolve({
    numPages: 5,
    async getOutline() {
      outlineCalls += 1;
      return [{ title: '第一章', dest: [0], items: [] }];
    }
  });
  try {
    const parsed = await parseRangeBook(
      {
        size: 1024 * 1024,
        async read(start, end) {
          return new Uint8Array(end - start);
        }
      },
      'local.pdf',
      'pdf_local_range',
      { metadataOnly: true }
    );
    assert.ok(parsed);
    assert.equal(lastGetDocumentArg?.rangeChunkSize, 256 * 1024);
    assert.equal(parsed.outline, null);
    assert.equal(outlineCalls, 0);
    await discardParsedBook(parsed);
  } finally {
    if (previousPromise === undefined) delete globalThis.__pdfMockPromise;
    else globalThis.__pdfMockPromise = previousPromise;
  }
});
